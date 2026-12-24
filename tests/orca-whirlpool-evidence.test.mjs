import test from "node:test";
import assert from "node:assert/strict";
import evidence from "../orca-whirlpool-evidence.js";

const PROGRAM = evidence.ORCA_WHIRLPOOL_PROGRAM_ID;
const TOKEN = evidence.TOKEN_PROGRAM_ID;
const CONFIG = "11111111111111111111111111111114";
const MINT_A = "11111111111111111111111111111112";
const MINT_B = "11111111111111111111111111111113";
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function keyBytes(value) {
  let n = 0n;
  for (const ch of value) n = n * 58n + BigInt(B58.indexOf(ch));
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(x => parseInt(x, 16));
  let z = 0; while (z < value.length && value[z] === "1") z++;
  const out = new Uint8Array(z + body.length); out.set(body, z);
  assert.equal(out.length, 32);
  return out;
}
function account(owner, bytes) {
  return { owner, executable: false, lamports: 100000, data: [Buffer.from(bytes).toString("base64"), "base64"] };
}
function mintAccount() {
  const bytes = new Uint8Array(82);
  bytes[44] = 9;
  bytes[45] = 1;
  return account(TOKEN, bytes);
}
function vaultAccount(mint, authority, amount) {
  const bytes = new Uint8Array(165);
  bytes.set(keyBytes(mint), 0);
  bytes.set(keyBytes(authority), 32);
  new DataView(bytes.buffer).setBigUint64(64, BigInt(amount), true);
  bytes[108] = 1;
  return account(TOKEN, bytes);
}
async function fixture() {
  const derived = await evidence.deriveOrcaWhirlpoolPda({
    whirlpoolsConfig: CONFIG, tokenMintA: MINT_A, tokenMintB: MINT_B, feeTierIndex: 64
  });
  const pool = new Uint8Array(evidence.WHIRLPOOL_LEN);
  pool.set(evidence.WHIRLPOOL_DISC, 0);
  pool.set(keyBytes(CONFIG), 8);
  pool[40] = derived.bump;
  new DataView(pool.buffer).setUint16(41, 64, true);
  new DataView(pool.buffer).setUint16(43, 64, true);
  new DataView(pool.buffer).setUint16(45, 300, true);
  new DataView(pool.buffer).setUint16(47, 300, true);
  pool[65] = 1;
  pool.set(keyBytes(MINT_A), 101);
  pool.set(keyBytes("11111111111111111111111111111115"), 133);
  pool.set(keyBytes(MINT_B), 181);
  pool.set(keyBytes("11111111111111111111111111111116"), 213);
  const poolInfo = account(PROGRAM, pool);
  const configBytes = new Uint8Array(evidence.CONFIG_LEN);
  configBytes.set(evidence.CONFIG_DISC, 0);
  const configInfo = account(PROGRAM, configBytes);
  const mintAInfo = mintAccount(), mintBInfo = mintAccount();
  const vaultAInfo = vaultAccount(MINT_A, derived.address, 12345);
  const vaultBInfo = vaultAccount(MINT_B, derived.address, 67890);
  const values = [poolInfo, configInfo, mintAInfo, mintBInfo, vaultAInfo, vaultBInfo];
  const rpcRequest = async (method, params) => {
    assert.equal(method, "getMultipleAccounts");
    assert.deepEqual(params[0], [derived.address, CONFIG, MINT_A, MINT_B,
      "11111111111111111111111111111115", "11111111111111111111111111111116"]);
    return { result: { context: { slot: 700 }, value: values } };
  };
  return { derived, poolInfo, values, rpcRequest };
}

test("validates Orca Whirlpool account, stored-bump PDA, config, classic mints and both vault bindings", async () => {
  const f = await fixture();
  const result = await evidence.verifyOrcaWhirlpoolPoolEvidence({
    poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.poolPdaVerified, true);
  assert.equal(result.configDiscriminatorVerified, true);
  assert.equal(result.mintPairVerified, true);
  assert.equal(result.vaultRelationshipVerified, true);
  assert.equal(result.vaultAuthorityVerified, true);
  assert.equal(result.vaultAmountA, "12345");
  assert.equal(result.vaultAmountB, "67890");
  assert.equal(result.accountCommitment, "confirmed");
  assert.equal(result.transactionTimeStateVerified, false);
  assert.equal(result.poolIdentityVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
});

test("rejects an Orca Whirlpool vault authority mismatch", async () => {
  const f = await fixture();
  const bytes = Buffer.from(f.values[4].data[0], "base64");
  bytes[32] ^= 1;
  f.values[4] = account(TOKEN, bytes);
  const result = await evidence.verifyOrcaWhirlpoolPoolEvidence({
    poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /authority mismatch/);
  assert.equal(result.executionApproval, "BLOCKED");
});

test("rejects stale Orca RPC state and a mismatched Whirlpool PDA", async () => {
  const f = await fixture();
  const stale = await evidence.verifyOrcaWhirlpoolPoolEvidence({
    poolAddress: f.derived.address, accountInfo: f.poolInfo,
    rpcRequest: f.rpcRequest, minimumContextSlot: 701
  });
  assert.equal(stale.ok, false);
  assert.match(stale.reason, /older than the required transaction slot/);
  const mismatch = await evidence.verifyOrcaWhirlpoolPoolEvidence({
    poolAddress: "11111111111111111111111111111117",
    accountInfo: f.poolInfo, rpcRequest: f.rpcRequest
  });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.reason, /PDA mismatch/);
  assert.equal(mismatch.executionApproval, "BLOCKED");
});

test("rejects Token-2022 mint accounts until their extension policy is verified", async () => {
  const f = await fixture();
  const bytes = new Uint8Array(82);
  bytes[45] = 1;
  f.values[2] = account("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", bytes);
  const result = await evidence.verifyOrcaWhirlpoolPoolEvidence({
    poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /owner or metadata invalid/);
  assert.equal(result.executionApproval, "BLOCKED");
});

test("Orca route-hop verifier rejects caller-forged Stage 16 route evidence", async () => {
  const result = await evidence.verifyOrcaWhirlpoolRouteHopEvidence({
    routeBinding: {
      signature: "forged", transactionSlot: 700,
      boundHops: [{
        protocolVariant: "Whirlpool",
        poolCpiProgramId: PROGRAM,
        poolCpiAssociationVerified: true,
        poolCpiInvocationCount: 1,
        poolAddress: "11111111111111111111111111111117",
        inputMint: MINT_A, outputMint: MINT_B
      }]
    },
    hopIndex: 0,
    rpcRequest: async () => { throw Error("must not call RPC"); }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /opaque verified Stage 16 route binding required/);
  assert.equal(result.routeHopBound, false);
  assert.equal(result.executionApproval, "BLOCKED");
});


test("rejects a Whirlpool pool owned by the wrong program", async () => {
  const f = await fixture();
  f.poolInfo.owner = TOKEN;
  const r = await evidence.verifyOrcaWhirlpoolPoolEvidence({ poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest });
  assert.equal(r.ok, false);
  assert.match(r.reason, /owner or metadata invalid/);
});

test("rejects truncated Whirlpool state data", async () => {
  const f = await fixture();
  f.poolInfo = account(PROGRAM, Buffer.from(f.poolInfo.data[0], "base64").subarray(0, evidence.WHIRLPOOL_LEN - 1));
  const r = await evidence.verifyOrcaWhirlpoolPoolEvidence({ poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest });
  assert.equal(r.ok, false);
  assert.match(r.reason, /length unsupported/);
});

test("rejects a Whirlpool discriminator mismatch", async () => {
  const f = await fixture();
  const b = Buffer.from(f.poolInfo.data[0], "base64");
  b[0] ^= 1;
  f.poolInfo = account(PROGRAM, b);
  const r = await evidence.verifyOrcaWhirlpoolPoolEvidence({ poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest });
  assert.equal(r.ok, false);
  assert.match(r.reason, /discriminator mismatch/);
});

test("rejects zero tick spacing and zero sqrt price", async () => {
  for (const mutate of [
    b => { b.writeUInt16LE(0, 41); },
    b => { b.fill(0, 65, 81); }
  ]) {
    const f = await fixture();
    const b = Buffer.from(f.poolInfo.data[0], "base64");
    mutate(b);
    f.poolInfo = account(PROGRAM, b);
    const r = await evidence.verifyOrcaWhirlpoolPoolEvidence({ poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest });
    assert.equal(r.ok, false);
    assert.match(r.reason, /tick spacing invalid|sqrt price is zero/);
  }
});

test("rejects a non-canonical or duplicate Whirlpool mint pair", async () => {
  const f = await fixture();
  const b = Buffer.from(f.poolInfo.data[0], "base64");
  b.copy(b, 101, 181, 213);
  f.poolInfo = account(PROGRAM, b);
  const r = await evidence.verifyOrcaWhirlpoolPoolEvidence({ poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest });
  assert.equal(r.ok, false);
  assert.match(r.reason, /mint order invalid/);
});

test("rejects a WhirlpoolsConfig account with the wrong owner", async () => {
  const f = await fixture();
  f.values[1].owner = TOKEN;
  const r = await evidence.verifyOrcaWhirlpoolPoolEvidence({ poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest });
  assert.equal(r.ok, false);
  assert.match(r.reason, /owner or metadata invalid/);
});

test("rejects a WhirlpoolsConfig discriminator mismatch", async () => {
  const f = await fixture();
  const b = Buffer.from(f.values[1].data[0], "base64");
  b[0] ^= 1;
  f.values[1] = account(PROGRAM, b);
  const r = await evidence.verifyOrcaWhirlpoolPoolEvidence({ poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest });
  assert.equal(r.ok, false);
  assert.match(r.reason, /WhirlpoolsConfig discriminator mismatch/);
});

test("rejects a Whirlpool vault whose mint does not match the pool state", async () => {
  const f = await fixture();
  const b = Buffer.from(f.values[4].data[0], "base64");
  b[0] ^= 1;
  f.values[4] = account(TOKEN, b);
  const r = await evidence.verifyOrcaWhirlpoolPoolEvidence({ poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest });
  assert.equal(r.ok, false);
  assert.match(r.reason, /mint mismatch/);
});

test("rejects Whirlpool vaults with a configured delegate", async () => {
  const f = await fixture();
  const b = Buffer.from(f.values[4].data[0], "base64");
  b[72] = 1;
  f.values[4] = account(TOKEN, b);
  const r = await evidence.verifyOrcaWhirlpoolPoolEvidence({ poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest });
  assert.equal(r.ok, false);
  assert.match(r.reason, /delegated token account unsupported/);
});

test("rejects Whirlpool vaults with a configured close authority", async () => {
  const f = await fixture();
  const b = Buffer.from(f.values[4].data[0], "base64");
  b[129] = 1;
  f.values[4] = account(TOKEN, b);
  const r = await evidence.verifyOrcaWhirlpoolPoolEvidence({ poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest });
  assert.equal(r.ok, false);
  assert.match(r.reason, /close-authority token account unsupported/);
});

test("rejects a pool account that changes between the initial read and confirmed snapshot", async () => {
  const f = await fixture();
  const b = Buffer.from(f.poolInfo.data[0], "base64");
  b[49] ^= 1;
  f.values[0] = account(PROGRAM, b);
  const r = await evidence.verifyOrcaWhirlpoolPoolEvidence({ poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest });
  assert.equal(r.ok, false);
  assert.match(r.reason, /changed between reads/);
});

test("rejects incomplete confirmed RPC snapshots and invalid minimum context slots", async () => {
  const f = await fixture();
  const incomplete = await evidence.verifyOrcaWhirlpoolPoolEvidence({
    poolAddress: f.derived.address, accountInfo: f.poolInfo,
    rpcRequest: async () => ({ result: { context: { slot: 700 }, value: [f.values[0], null, ...f.values.slice(2)] } })
  });
  assert.equal(incomplete.ok, false);
  assert.match(incomplete.reason, /snapshot incomplete/);
  const invalidSlot = await evidence.verifyOrcaWhirlpoolPoolEvidence({
    poolAddress: f.derived.address, accountInfo: f.poolInfo, rpcRequest: f.rpcRequest, minimumContextSlot: 0
  });
  assert.equal(invalidSlot.ok, false);
  assert.match(invalidSlot.reason, /minimum RPC context slot invalid/);
});
