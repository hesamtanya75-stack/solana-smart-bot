import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import evidence from "../meteora-dlmm-evidence.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureBase64 = fs.readFileSync(path.join(here, "fixtures/meteora-lb-pair-sdk-fixture.b64"), "utf8").trim();
const account = (owner = evidence.METEORA_DLMM_PROGRAM_ID, data = fixtureBase64) => ({
  owner,
  executable: false,
  lamports: 1_000_000,
  data: [data, "base64"]
});

test("decodes the pinned official Meteora SDK LbPair binary fixture without granting pool identity", () => {
  const result = evidence.decodeMeteoraLbPairAccount({
    accountAddress: "9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd",
    accountInfo: account()
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.accountLength, 904);
  assert.equal(result.accountOwnerVerified, true);
  assert.equal(result.discriminatorVerified, true);
  assert.equal(result.supportedLayoutVersion, 1);
  assert.equal(result.pairType, 2);
  assert.equal(result.activeId, 0);
  assert.equal(result.binStep, 10);
  assert.equal(result.status, 0);
  assert.equal(result.tokenXMint, "BBZU4HYvY4qMGE5MbWsVxGweGBZJqGRsgH8tAEAKusNk");
  assert.equal(result.tokenYMint, "31iVdsS8fkURXg737XQwYhXVAuGv2vNYHjyDiURStkaU");
  assert.equal(result.reserveX, "DDVpGjEz7Ay6QSyCJX5FpJhnYYYFUJ5kNdwy3ZrQP9u6");
  assert.equal(result.reserveY, "9LqVUn45rtZqMmNSr7wSpJUy2Qqd6VE5q3QN7t7oJL8v");
  assert.equal(result.oracle, "FviPunh9kSt1XRBdHiWd5FNdTe5MJmqGfSEQdNfHTQV4");
  assert.equal(result.tokenMintXProgramFlag, 0);
  assert.equal(result.tokenMintYProgramFlag, 0);
  assert.equal(result.poolPdaVerified, false);
  assert.equal(result.reservePdasVerified, false);
  assert.equal(result.mintAccountsVerified, false);
  assert.equal(result.reserveAccountsVerified, false);
  assert.equal(result.poolIdentityVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
});

test("rejects wrong Meteora program owner and executable account metadata", () => {
  let result = evidence.decodeMeteoraLbPairAccount({ accountInfo: account("11111111111111111111111111111111") });
  assert.equal(result.ok, false);
  assert.match(result.reason, /owner or metadata invalid/);
  result = evidence.decodeMeteoraLbPairAccount({ accountInfo: { ...account(), executable: true } });
  assert.equal(result.ok, false);
  assert.match(result.reason, /owner or metadata invalid/);
});

test("rejects unknown discriminator and unsupported account lengths", () => {
  const bytes = Buffer.from(fixtureBase64, "base64");
  bytes[0] ^= 1;
  let result = evidence.decodeMeteoraLbPairAccount({ accountInfo: account(evidence.METEORA_DLMM_PROGRAM_ID, bytes.toString("base64")) });
  assert.equal(result.ok, false);
  assert.match(result.reason, /discriminator mismatch/);
  result = evidence.decodeMeteoraLbPairAccount({ accountInfo: account(evidence.METEORA_DLMM_PROGRAM_ID, Buffer.from([1, 2, 3]).toString("base64")) });
  assert.equal(result.ok, false);
  assert.match(result.reason, /length unsupported/);
});

test("rejects unsupported pair type, status, token flags, layout version, and zero bin step", () => {
  const mutate = (offset, value) => {
    const bytes = Buffer.from(fixtureBase64, "base64");
    bytes[offset] = value;
    return bytes.toString("base64");
  };
  const cases = [
    [evidence.OFFSETS.pairType, 4, /pair type unsupported/],
    [evidence.OFFSETS.status, 2, /status unsupported/],
    [evidence.OFFSETS.tokenMintXProgramFlag, 2, /token program flag unsupported/],
    [evidence.OFFSETS.version, 2, /layout version unsupported/],
    [evidence.OFFSETS.binStep, 0, /bin step invalid/]
  ];
  for (const [offset, value, pattern] of cases) {
    const result = evidence.decodeMeteoraLbPairAccount({ accountInfo: account(evidence.METEORA_DLMM_PROGRAM_ID, mutate(offset, value)) });
    assert.equal(result.ok, false);
    assert.match(result.reason, pattern);
  }
});

test("rejects malformed base64 and duplicate or default mint/reserve keys", () => {
  let result = evidence.decodeMeteoraLbPairAccount({ accountInfo: account(evidence.METEORA_DLMM_PROGRAM_ID, "not base64!") });
  assert.equal(result.ok, false);
  assert.match(result.reason, /base64 data invalid/);
  const bytes = Buffer.from(fixtureBase64, "base64");
  bytes.fill(0, evidence.OFFSETS.tokenYMint, evidence.OFFSETS.tokenYMint + 32);
  result = evidence.decodeMeteoraLbPairAccount({ accountInfo: account(evidence.METEORA_DLMM_PROGRAM_ID, bytes.toString("base64")) });
  assert.equal(result.ok, false);
  assert.match(result.reason, /mint pair invalid/);
});

test("re-derives both Meteora reserve PDAs from the official SDK LbPair fixture", async () => {
  const result = await evidence.verifyMeteoraReservePdas({
    accountAddress: "9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd",
    accountInfo: account()
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.reservePdasVerified, true);
  assert.equal(result.reserveX, "DDVpGjEz7Ay6QSyCJX5FpJhnYYYFUJ5kNdwy3ZrQP9u6");
  assert.equal(result.reserveY, "9LqVUn45rtZqMmNSr7wSpJUy2Qqd6VE5q3QN7t7oJL8v");
  assert.equal(Number.isInteger(result.reserveXBump), true);
  assert.equal(Number.isInteger(result.reserveYBump), true);
  assert.equal(result.poolPdaVerified, false);
  assert.equal(result.mintAccountsVerified, false);
  assert.equal(result.reserveAccountsVerified, false);
  assert.equal(result.poolIdentityVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
});

test("rejects a mismatched Meteora pool address when deriving reserve PDAs", async () => {
  const result = await evidence.verifyMeteoraReservePdas({
    accountAddress: "11111111111111111111111111111111",
    accountInfo: account()
  });
  assert.equal(result.ok, false);
  assert.equal(result.reservePdasVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
});

test("re-derives the PairType=2 Meteora pool PDA from pinned SDK seeds", async () => {
  const result = await evidence.verifyMeteoraPoolPda({
    accountAddress: "9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd",
    accountInfo: account()
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.poolPdaVerified, true);
  assert.equal(Number.isInteger(result.poolPdaBump), true);
  assert.equal(result.reservePdasVerified, false);
  assert.equal(result.mintAccountsVerified, false);
  assert.equal(result.reserveAccountsVerified, false);
  assert.equal(result.poolIdentityVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
});

test("rejects mismatched and unsupported Meteora pool PDA evidence", async () => {
  const mismatch = await evidence.verifyMeteoraPoolPda({
    accountAddress: "11111111111111111111111111111111",
    accountInfo: account()
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.poolPdaVerified, false);
  assert.equal(mismatch.executionApproval, "BLOCKED");

  const bytes = Buffer.from(fixtureBase64, "base64");
  bytes[evidence.OFFSETS.pairType] = 0;
  const unsupported = await evidence.verifyMeteoraPoolPda({
    accountAddress: "9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd",
    accountInfo: account(evidence.METEORA_DLMM_PROGRAM_ID, bytes.toString("base64"))
  });
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.reason, /pair type is not yet supported/);
  assert.equal(unsupported.poolPdaVerified, false);
  assert.equal(unsupported.executionApproval, "BLOCKED");
});

test("decoder is fail-closed and never throws for missing or malformed input", () => {
  for (const input of [undefined, null, {}, { accountInfo: null }, { accountInfo: { ...account(), data: null } }]) {
    assert.doesNotThrow(() => {
      const result = evidence.decodeMeteoraLbPairAccount(input);
      assert.equal(result.ok, false);
      assert.equal(result.executionApproval, "BLOCKED");
    });
  }
});

test("composes Meteora PairType=2 pool PDA and both reserve PDA proofs from one pinned LbPair snapshot", async () => {
  const result = await evidence.verifyMeteoraPoolAndReservePdas({
    accountAddress: "9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd",
    accountInfo: account()
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.poolPdaVerified, true);
  assert.equal(result.reservePdasVerified, true);
  assert.equal(Number.isInteger(result.poolPdaBump), true);
  assert.equal(Number.isInteger(result.reserveXBump), true);
  assert.equal(Number.isInteger(result.reserveYBump), true);
  assert.equal(result.mintAccountsVerified, false);
  assert.equal(result.reserveAccountsVerified, false);
  assert.equal(result.transactionTimeStateVerified, false);
  assert.equal(result.poolIdentityVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
});

test("combined Meteora PDA proof rejects unsupported pair types and mismatched pool addresses", async () => {
  const bytes = Buffer.from(fixtureBase64, "base64");
  bytes[evidence.OFFSETS.pairType] = 0;
  const unsupported = await evidence.verifyMeteoraPoolAndReservePdas({
    accountAddress: "9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd",
    accountInfo: account(evidence.METEORA_DLMM_PROGRAM_ID, bytes.toString("base64"))
  });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.poolPdaVerified, false);
  assert.equal(unsupported.reservePdasVerified, false);
  assert.equal(unsupported.executionApproval, "BLOCKED");

  const mismatch = await evidence.verifyMeteoraPoolAndReservePdas({
    accountAddress: "11111111111111111111111111111111",
    accountInfo: account()
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.poolPdaVerified, false);
  assert.equal(mismatch.reservePdasVerified, false);
  assert.equal(mismatch.executionApproval, "BLOCKED");
});


test("binds Meteora classic mint and reserve accounts to one confirmed LbPair snapshot", async () => {
  const mint = () => {
    const bytes = new Uint8Array(82);
    bytes[45] = 1;
    bytes[44] = 6;
    return { owner: evidence.TOKEN_PROGRAM_ID || "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", executable: false, lamports: 1000, data: [Buffer.from(bytes).toString("base64"), "base64"] };
  };
  const reserve = (mintKey, amount) => {
    const bytes = new Uint8Array(165);
    const encode = key => {
      const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
      let n = 0n; for (const c of key) n = n * 58n + BigInt(alphabet.indexOf(c));
      let h = n.toString(16); if (h.length % 2) h = "0" + h;
      const body = h === "00" ? [] : h.match(/.{2}/g).map(x => parseInt(x, 16));
      let z = 0; while (key[z] === "1") z++;
      const out = new Uint8Array(z + body.length); out.set(body, z); return out;
    };
    bytes.set(encode(mintKey), 0);
    bytes.set(encode("9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd"), 32);
    new DataView(bytes.buffer).setBigUint64(64, BigInt(amount), true);
    bytes[108] = 1;
    return { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", executable: false, lamports: 1000, data: [Buffer.from(bytes).toString("base64"), "base64"] };
  };
  const pool = account();
  const values = [
    pool,
    mint(),
    mint(),
    reserve("BBZU4HYvY4qMGE5MbWsVxGweGBZJqGRsgH8tAEAKusNk", 1234),
    reserve("31iVdsS8fkURXg737XQwYhXVAuGv2vNYHjyDiURStkaU", 5678)
  ];
  const rpcRequest = async (method, params) => {
    assert.equal(method, "getMultipleAccounts");
    assert.deepEqual(params[0], [
      "9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd",
      "BBZU4HYvY4qMGE5MbWsVxGweGBZJqGRsgH8tAEAKusNk",
      "31iVdsS8fkURXg737XQwYhXVAuGv2vNYHjyDiURStkaU",
      "DDVpGjEz7Ay6QSyCJX5FpJhnYYYFUJ5kNdwy3ZrQP9u6",
      "9LqVUn45rtZqMmNSr7wSpJUy2Qqd6VE5q3QN7t7oJL8v"
    ]);
    return { result: { context: { slot: 500 }, value: values } };
  };
  const result = await evidence.verifyMeteoraMintAndReserveAccounts({
    accountAddress: "9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd",
    accountInfo: pool,
    rpcRequest
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.poolPdaVerified, true);
  assert.equal(result.reservePdasVerified, true);
  assert.equal(result.mintAccountsVerified, true);
  assert.equal(result.reserveAccountsVerified, true);
  assert.equal(result.reserveAmountX, "1234");
  assert.equal(result.reserveAmountY, "5678");
  assert.equal(result.accountRpcContextSlot, 500);
  assert.equal(result.transactionTimeStateVerified, false);
  assert.equal(result.poolIdentityVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");

  const reserveBytes = Buffer.from(values[3].data[0], "base64");
  reserveBytes[32] ^= 1;
  values[3] = { ...values[3], data: [reserveBytes.toString("base64"), "base64"] };
  const wrongAuthority = await evidence.verifyMeteoraMintAndReserveAccounts({
    accountAddress: "9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd",
    accountInfo: pool,
    rpcRequest
  });
  assert.equal(wrongAuthority.ok, false);
  assert.equal(wrongAuthority.reserveAccountsVerified, false);
  assert.equal(wrongAuthority.executionApproval, "BLOCKED");

  const stale = await evidence.verifyMeteoraMintAndReserveAccounts({
    accountAddress: "9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd",
    accountInfo: pool,
    rpcRequest,
    minimumContextSlot: 501
  });
  assert.equal(stale.ok, false);
  assert.match(stale.reason, /older than the required transaction slot/);
  assert.equal(stale.executionApproval, "BLOCKED");
});

test("Meteora mint/reserve binding rejects missing account snapshots", async () => {
  const pool = account();
  const base = async () => ({ result: { context: { slot: 500 }, value: [pool, ...Array.from({ length: 4 }, () => null)] } });
  const missing = await evidence.verifyMeteoraMintAndReserveAccounts({
    accountAddress: "9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd", accountInfo: pool, rpcRequest: base
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.mintAccountsVerified, false);
  assert.equal(missing.reserveAccountsVerified, false);
  assert.equal(missing.executionApproval, "BLOCKED");
});

test("Meteora route-hop verifier rejects forged route bindings and invalid hop indexes", async () => {
  const forged = await evidence.verifyMeteoraDlmmRouteHopEvidence({
    routeBinding: {
      signature: "fake",
      transactionSlot: 500,
      boundHops: [{
        protocolVariant: "MeteoraDlmm",
        poolCpiProgramId: evidence.METEORA_DLMM_PROGRAM_ID,
        poolCpiAssociationVerified: true,
        poolCpiInvocationCount: 1,
        poolAddress: "9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd",
        inputMint: "BBZU4HYvY4qMGE5MbWsVxGweGBZJqGRsgH8tAEAKusNk",
        outputMint: "31iVdsS8fkURXg737XQwYhXVAuGv2vNYHjyDiURStkaU"
      }]
    },
    hopIndex: 0,
    accountInfo: account(),
    rpcRequest: async () => { throw Error("must not call RPC for forged route evidence"); }
  });
  assert.equal(forged.ok, false);
  assert.match(forged.reason, /opaque verified Stage 16 route binding required/);
  assert.equal(forged.routeHopBound, false);
  assert.equal(forged.poolIdentityVerified, false);
  assert.equal(forged.executionApproval, "BLOCKED");
});

test("Meteora route-hop verifier fails closed for an out-of-range hop", async () => {
  const result = await evidence.verifyMeteoraDlmmRouteHopEvidence({
    routeBinding: {},
    hopIndex: 99
  });
  assert.equal(result.ok, false);
  assert.equal(result.routeHopBound, false);
  assert.equal(result.executionApproval, "BLOCKED");
});
