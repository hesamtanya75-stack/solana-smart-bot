import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const stage11 = require("../solana-stage11-binding.js");
const stage16 = require("../solana-stage16-route-binding.js");
const cpmm = require("../raydium-cpmm-pda-evidence.js");

const TOKEN = cpmm.TOKEN;
const TOKEN_2022 = cpmm.TOKEN_2022;
const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const SIGNATURE = "1".repeat(64);
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function b58e(bytes) {
  let n = BigInt("0x" + Buffer.from(bytes).toString("hex") || "0"), out = "";
  while (n) { const r = Number(n % 58n); n /= 58n; out = B58[r] + out; }
  let z = 0; while (z < bytes.length && bytes[z] === 0) z++;
  return "1".repeat(z) + out;
}
function b58d(value) {
  let n = 0n;
  for (const ch of value) n = n * 58n + BigInt(B58.indexOf(ch));
  let hex = n.toString(16); if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? Buffer.alloc(0) : Buffer.from(hex, "hex");
  let z = 0; while (z < value.length && value[z] === "1") z++;
  return Buffer.concat([Buffer.alloc(z), body]);
}
function key(i) { const bytes = Buffer.alloc(32); bytes[31] = i; return b58e(bytes); }
function info(owner, bytes, executable = false) {
  return { owner, executable, lamports: 1_000_000, data: [bytes.toString("base64"), "base64"] };
}
function tokenAccount(mint, authority, token2022 = false) {
  const bytes = Buffer.alloc(token2022 ? 178 : 165);
  b58d(mint).copy(bytes, 0); b58d(authority).copy(bytes, 32);
  bytes.writeBigUInt64LE(123n, 64); bytes[108] = 1;
  if (token2022) { bytes[165] = 2; bytes.writeUInt16LE(2, 166); bytes.writeUInt16LE(8, 168); }
  return bytes;
}
function cpmmFixture(rpcContextSlot = 200) {
  const mint0 = key(2), mint1 = key(3);
  const config = cpmm.findPda([Buffer.from("amm_config"), Buffer.from([0, 11])]);
  const configKey = config.address;
  const authority = cpmm.findPda([Buffer.from("vault_and_lp_mint_auth_seed")]);
  const pool = cpmm.findPda([Buffer.from("pool"), b58d(configKey), b58d(mint0), b58d(mint1)]);
  const vault0 = cpmm.findPda([Buffer.from("pool_vault"), b58d(pool.address), b58d(mint0)]);
  const vault1 = cpmm.findPda([Buffer.from("pool_vault"), b58d(pool.address), b58d(mint1)]);
  const lp = cpmm.findPda([Buffer.from("pool_lp_mint"), b58d(pool.address)]);
  const observation = cpmm.findPda([Buffer.from("observation"), b58d(pool.address)]);
  const poolBytes = Buffer.alloc(637);
  createHash("sha256").update("account:PoolState").digest().subarray(0, 8).copy(poolBytes);
  [configKey, key(4), vault0.address, vault1.address, lp.address, mint0, mint1,
    TOKEN_2022, TOKEN, observation.address].forEach((value, i) => b58d(value).copy(poolBytes, 8 + i * 32));
  poolBytes[328] = authority.bump; poolBytes[330] = 9; poolBytes[331] = 6; poolBytes[332] = 8;
  const configBytes = Buffer.alloc(236);
  createHash("sha256").update("account:AmmConfig").digest().subarray(0, 8).copy(configBytes);
  configBytes[8] = config.bump; configBytes.writeUInt16LE(11, 10);
  const mint0Bytes = Buffer.alloc(82); mint0Bytes[44] = 6; mint0Bytes[45] = 1;
  const mint1Bytes = Buffer.alloc(82); mint1Bytes[44] = 8; mint1Bytes[45] = 1;
  const lpBytes = Buffer.alloc(82); lpBytes[44] = 9; lpBytes[45] = 1;
  const programBytes = Buffer.alloc(36); programBytes.writeUInt32LE(2, 0);
  const evidence = cpmm.verifyRaydiumCpmmPdaVaultEvidence({
    poolAddress: pool.address, ammConfigAddress: config.address, rpcContextSlot,
    accounts: [
      info(LOADER, programBytes, true), info(cpmm.PROGRAM_ID, poolBytes), info(cpmm.PROGRAM_ID, configBytes),
      info(TOKEN_2022, mint0Bytes), info(TOKEN, mint1Bytes),
      info(TOKEN_2022, tokenAccount(mint0, authority.address, true)),
      info(TOKEN, tokenAccount(mint1, authority.address)),
      info(TOKEN, lpBytes), info(cpmm.PROGRAM_ID, Buffer.alloc(4075))
    ]
  });
  assert.equal(evidence.ok, true, evidence.reason);
  return { evidence, authority: authority.address, pool: pool.address, config: config.address,
    mint0, mint1, vault0: vault0.address, vault1: vault1.address, observation: observation.address };
}
function transferCheckedData(amount, decimals) {
  const bytes = Buffer.alloc(10); bytes[0] = 12; bytes.writeBigUInt64LE(BigInt(amount), 1); bytes[9] = decimals;
  return b58e(bytes);
}
function swapBaseOutputData(maxIn, out) {
  const bytes = Buffer.alloc(24);
  createHash("sha256").update("global:swap_base_output").digest().subarray(0, 8).copy(bytes);
  bytes.writeBigUInt64LE(BigInt(maxIn), 8); bytes.writeBigUInt64LE(BigInt(out), 16);
  return b58e(bytes);
}
function transactionFixture({ cpmmSlot = 200 } = {}) {
  const p = cpmmFixture(cpmmSlot);
  const wallet = key(20), sourceAta = key(21), destinationAta = key(22);
  const roles = [wallet, p.authority, p.config, p.pool, sourceAta, destinationAta,
    p.vault1, p.vault0, TOKEN, TOKEN_2022, p.mint1, p.mint0, p.observation];
  const accountKeys = [...new Set([...roles, cpmm.PROGRAM_ID])];
  const index = value => accountKeys.indexOf(value);
  const transaction = {
    slot: 100,
    blockTime: 1797869425,
    transaction: {
      signatures: [SIGNATURE],
      message: {
        accountKeys,
        header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
        instructions: [{
          programIdIndex: index(cpmm.PROGRAM_ID),
          accounts: roles.map(index),
          data: swapBaseOutputData(5792, 42277527)
        }],
        addressTableLookups: []
      }
    },
    meta: {
      err: null,
      loadedAddresses: { writable: [], readonly: [] },
      innerInstructions: [{
        index: 0,
        instructions: [
          { programIdIndex: index(TOKEN), accounts: [index(sourceAta), index(p.mint1), index(p.vault1), index(wallet)], data: transferCheckedData(5037, 8), stackHeight: 2 },
          { programIdIndex: index(TOKEN_2022), accounts: [index(p.vault0), index(p.mint0), index(destinationAta), index(p.authority)], data: transferCheckedData(43585080, 6), stackHeight: 2 }
        ]
      }]
    }
  };
  const rpcRequest = async method => {
    if (method === "getTransaction") return { result: transaction };
    throw new Error("unexpected RPC method");
  };
  return { p, transaction, rpcRequest, wallet, sourceAta, destinationAta };
}
async function stage11Evidence(input) {
  return stage11.fetchAndVerifyStage11Evidence({
    rpcRequest: input.rpcRequest,
    signature: SIGNATURE,
    allowedCpiProgramIds: [TOKEN, TOKEN_2022],
    expectedCpiProgramIds: [TOKEN, TOKEN_2022]
  });
}

test("Raydium CPMM pool binding rejects caller-forged route and raw RPC evidence", () => {
  const forged = stage16.evaluateRaydiumCpmmPoolIdentityBinding({
    routeBinding: { ok: true, signature: "fake", transactionSlot: 123, boundHops: [] },
    cpmmPdaVaultEvidence: { ok: true }
  });
  assert.equal(forged.ok, false);
  assert.equal(forged.executionApproval, "BLOCKED");
});

test("Raydium CPMM binding rejects missing evidence and stays fail-closed", () => {
  const result = stage16.evaluateRaydiumCpmmPoolIdentityBinding({});
  assert.equal(result.ok, false);
  assert.equal(result.executionApproval, "BLOCKED");
});

test("Stage 16 binds a direct CPMM top-level swap to the verified PoolState and same-instruction token CPI transfers", async () => {
  const input = transactionFixture();
  const s11 = await stage11Evidence(input);
  assert.equal(s11.ok, true, s11.reason);
  assert.equal(s11.alt.lookupTablesPresent, false);
  const binding = stage16.evaluateRaydiumCpmmTransactionIdentityBinding({
    stage11Evidence: s11,
    cpmmPdaVaultEvidence: input.p.evidence
  });
  assert.equal(binding.ok, true, binding.reason);
  assert.equal(stage16.isVerifiedRaydiumCpmmTransactionIdentityBinding(binding), true);
  assert.equal(binding.signature, SIGNATURE);
  assert.equal(binding.transactionSlot, 100);
  assert.equal(binding.instruction, "swap_base_output");
  assert.equal(binding.actualInputAmount, "5037");
  assert.equal(binding.maxAmountIn, "5792");
  assert.equal(binding.instructionAmountOut, "42277527");
  assert.equal(binding.grossOutputTransferAmount, "43585080");
  assert.equal(binding.executionApproval, "BLOCKED");
  assert.equal(stage16.isVerifiedRaydiumCpmmTransactionIdentityBinding({ ...binding }), false);
});

test("Stage 16 direct CPMM binding rejects mismatched CPI vault, mint, or authority and keeps approval blocked", async () => {
  const input = transactionFixture();
  input.transaction.meta.innerInstructions[0].instructions[1].accounts[2] =
    0;
  const s11 = await stage11Evidence(input);
  assert.equal(s11.ok, true, s11.reason);
  const binding = stage16.evaluateRaydiumCpmmTransactionIdentityBinding({
    stage11Evidence: s11,
    cpmmPdaVaultEvidence: input.p.evidence
  });
  assert.equal(binding.ok, false);
  assert.match(binding.reason, /matching input and output transferChecked/);
  assert.equal(binding.executionApproval, "BLOCKED");
});

test("Stage 16 direct CPMM binding rejects forged evidence and stale pool snapshots", async () => {
  const input = transactionFixture();
  const s11 = await stage11Evidence(input);
  const forged = stage16.evaluateRaydiumCpmmTransactionIdentityBinding({
    stage11Evidence: { ...s11 }, cpmmPdaVaultEvidence: input.p.evidence
  });
  assert.equal(forged.ok, false);
  assert.equal(forged.executionApproval, "BLOCKED");
  const staleInput = transactionFixture({ cpmmSlot: 99 });
  const staleStage11 = await stage11Evidence(staleInput);
  assert.equal(staleStage11.ok, true, staleStage11.reason);
  const staleResult = stage16.evaluateRaydiumCpmmTransactionIdentityBinding({
    stage11Evidence: staleStage11, cpmmPdaVaultEvidence: staleInput.p.evidence
  });
  assert.equal(staleResult.ok, false);
  assert.match(staleResult.reason, /snapshot must be at or after/);
  assert.equal(staleResult.executionApproval, "BLOCKED");
});


test("Stage 16 direct CPMM binding rejects unverified remaining accounts and stays fail-closed", async () => {
  const input = transactionFixture();
  const extraAccount = key(99);
  input.transaction.transaction.message.accountKeys.push(extraAccount);
  input.transaction.transaction.message.instructions[0].accounts.push(
    input.transaction.transaction.message.accountKeys.length - 1
  );
  const s11 = await stage11Evidence(input);
  assert.equal(s11.ok, true, s11.reason);
  const binding = stage16.evaluateRaydiumCpmmTransactionIdentityBinding({
    stage11Evidence: s11,
    cpmmPdaVaultEvidence: input.p.evidence
  });
  assert.equal(binding.ok, false);
  assert.match(binding.reason, /13-account layout exactly; extra accounts are unsupported/);
  assert.equal(binding.executionApproval, "BLOCKED");
});


const UNSUPPORTED_CPMM_INSTRUCTIONS = Object.freeze([
  "create_amm_config",
  "update_amm_config",
  "update_pool_status",
  "collect_protocol_fee",
  "collect_fund_fee",
  "collect_creator_fee",
  "collect_creator_fee_permissionless",
  "create_permission_pda",
  "close_permission_pda",
  "create_creator_fee_share",
  "close_creator_fee_share",
  "initialize",
  "initialize_v2",
  "initialize_with_permission",
  "deposit",
  "withdraw",
  "swap_base_input",
  "create_support_mint_associated",
  "close_support_mint_associated",
  "collect_excess_lamports"
]);

test("Stage 16 rejects every unsupported CPMM instruction in the 21-handler inventory", async t => {
  for (const instructionName of UNSUPPORTED_CPMM_INSTRUCTIONS) {
    await t.test(instructionName, async () => {
      const input = transactionFixture();
      const data = Buffer.alloc(8);
      createHash("sha256").update("global:" + instructionName).digest().subarray(0, 8).copy(data);
      input.transaction.transaction.message.instructions[0].data = b58e(data);
      const s11 = await stage11Evidence(input);
      assert.equal(s11.ok, true, s11.reason);
      const result = stage16.evaluateRaydiumCpmmTransactionIdentityBinding({
        stage11Evidence: s11,
        cpmmPdaVaultEvidence: input.p.evidence
      });
      assert.equal(result.ok, false, instructionName + " must remain unsupported");
      assert.match(result.reason, /not the supported swap_base_output layout/);
      assert.equal(result.executionApproval, "BLOCKED");
      assert.notEqual(result.signingAllowed, true, instructionName + " must never permit signing");
      assert.notEqual(result.submissionAllowed, true, instructionName + " must never permit submission");
    });
  }
});
