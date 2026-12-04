import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeRaydiumCpmmFinalizedAccountInfo,
  normalizeSolanaAccountInfo
} from "../raydium-cpmm-rpc-snapshot.mjs";
import { RAYDIUM_CPMM_PROGRAM_IDS } from "../raydium-cpmm-pool-state.mjs";

function response({ cluster = "mainnet-beta", slot = 123456, owner,
  value = {}, data = "AQIDBA==" } = {}) {
  return {
    jsonrpc: "2.0",
    id: 1,
    result: {
      context: { slot },
      value: {
        lamports: 1000000,
        owner: owner ?? RAYDIUM_CPMM_PROGRAM_IDS[cluster],
        data: [data, "base64"],
        executable: false,
        rentEpoch: 400
      }
    }
  };
}

function input(overrides = {}) {
  const cluster = overrides.cluster ?? "mainnet-beta";
  return {
    cluster,
    requestedCommitment: "finalized",
    response: response({ cluster, ...overrides })
  };
}

test("normalizes a finalized account response without overstating provenance", () => {
  const result = normalizeRaydiumCpmmFinalizedAccountInfo(input());
  assert.equal(result.cluster, "mainnet-beta");
  assert.equal(result.contextSlot, 123456);
  assert.equal(result.accountOwnerProgramId, RAYDIUM_CPMM_PROGRAM_IDS["mainnet-beta"]);
  assert.equal(result.dataBase64, "AQIDBA==");
  assert.equal(result.lamports, 1000000);
  assert.equal(result.executable, false);
  assert.equal(result.rentEpoch, 400);
  assert.equal(result.requestedCommitment, "finalized");
  assert.equal(result.finalizedCommitmentClaimedByCaller, true);
  assert.equal(result.finalizedCommitmentIndependentlyVerified, false);
  assert.equal(result.rpcProviderAuthenticated, false);
  assert.equal(result.responseIntegrityVerified, false);
  assert.equal(result.approved, false);
});

test("requires explicit supported cluster and finalized commitment", () => {
  assert.throws(
    () => normalizeRaydiumCpmmFinalizedAccountInfo({
      ...input(), cluster: "testnet"
    }),
    /explicit supported cluster/
  );
  assert.throws(
    () => normalizeRaydiumCpmmFinalizedAccountInfo({
      ...input(), requestedCommitment: "confirmed"
    }),
    /requested commitment finalized/
  );
});

test("rejects non-existing accounts, invalid slots, and owner mismatches", () => {
  const missing = input();
  missing.response.result.value = null;
  assert.throws(
    () => normalizeRaydiumCpmmFinalizedAccountInfo(missing),
    /account does not exist/
  );
  assert.throws(
    () => normalizeRaydiumCpmmFinalizedAccountInfo(input({ slot: 0 })),
    /positive safe integer/
  );
  assert.throws(
    () => normalizeRaydiumCpmmFinalizedAccountInfo(input({ owner: "11111111111111111111111111111111" })),
    /owner does not match/
  );
});

test("rejects executable accounts, malformed data tuples, and invalid balances", () => {
  const executable = input();
  executable.response.result.value.executable = true;
  assert.throws(
    () => normalizeRaydiumCpmmFinalizedAccountInfo(executable),
    /must not be executable/
  );
  const malformed = input();
  malformed.response.result.value.data = ["AQIDBA==", "jsonParsed"];
  assert.throws(
    () => normalizeRaydiumCpmmFinalizedAccountInfo(malformed),
    /base64 tuple/
  );
  const invalidLamports = input();
  invalidLamports.response.result.value.lamports = Number.MAX_SAFE_INTEGER + 1;
  assert.throws(
    () => normalizeRaydiumCpmmFinalizedAccountInfo(invalidLamports),
    /non-negative safe integer/
  );
});

test("rejects accessors and unknown RPC fields without invoking getters", () => {
  const malicious = input();
  let invoked = false;
  Object.defineProperty(malicious.response.result.context, "slot", {
    enumerable: true,
    get() { invoked = true; throw new Error("must not execute"); }
  });
  assert.throws(
    () => normalizeRaydiumCpmmFinalizedAccountInfo(malicious),
    /accessors or hidden fields/
  );
  assert.equal(invoked, false);

  const extra = input();
  extra.response.debug = true;
  assert.throws(
    () => normalizeRaydiumCpmmFinalizedAccountInfo(extra),
    /missing or unsupported fields/
  );
});

test("snapshots account data tuple descriptors without Proxy get-trap reads", () => {
  const malicious = input();
  const original = malicious.response.result.value.data;
  let getTrapReads = 0;
  malicious.response.result.value.data = new Proxy(original, {
    get(target, property, receiver) {
      getTrapReads++;
      if (property === "0") return "AAAA";
      if (property === "1") return "jsonParsed";
      if (property === "length") return 0;
      return Reflect.get(target, property, receiver);
    }
  });
  const result = normalizeRaydiumCpmmFinalizedAccountInfo(malicious);
  assert.equal(result.dataBase64, "AQIDBA==");
  assert.equal(getTrapReads, 0);
});

test("rejects sparse or decorated account data tuples", () => {
  const sparse = input();
  sparse.response.result.value.data = ["AQIDBA=="];
  sparse.response.result.value.data.length = 2;
  assert.throws(
    () => normalizeRaydiumCpmmFinalizedAccountInfo(sparse),
    /dense, undecorated/
  );
  const decorated = input();
  decorated.response.result.value.data.extra = true;
  assert.throws(
    () => normalizeRaydiumCpmmFinalizedAccountInfo(decorated),
    /dense, undecorated/
  );
});

test("generic account normalization requires canonical expected and observed owner program IDs", () => {
  const tokenProgramId = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const valid = normalizeSolanaAccountInfo({
    cluster: "mainnet-beta",
    requestedCommitment: "finalized",
    expectedOwnerProgramId: tokenProgramId,
    response: response({ owner: tokenProgramId })
  });
  assert.equal(valid.accountOwnerProgramId, tokenProgramId);

  assert.throws(() => normalizeSolanaAccountInfo({
    cluster: "mainnet-beta",
    requestedCommitment: "finalized",
    expectedOwnerProgramId: "not-a-public-key",
    response: response({ owner: "not-a-public-key" })
  }), /canonical expected owner program ID/);

  assert.throws(() => normalizeSolanaAccountInfo({
    cluster: "mainnet-beta",
    requestedCommitment: "finalized",
    expectedOwnerProgramId: tokenProgramId,
    response: response({ owner: "not-a-public-key" })
  }), /owner does not match/);
});
