import test from "node:test";
import assert from "node:assert/strict";
import evidence from "../solana-account-evidence.js";
import { inspectAta } from "../scripts/verify-ata-readonly.mjs";

const WALLET = "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy";
const MINT = evidence.WRAPPED_SOL_MINT;
const TOKEN = evidence.TOKEN_PROGRAM_ID;
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function keyBytes(value) {
  let n = 0n;
  for (const char of value) n = n * 58n + BigInt(ALPHABET.indexOf(char));
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(x => parseInt(x, 16));
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  const bytes = new Uint8Array(zeroes + body.length);
  bytes.set(body, zeroes);
  return bytes;
}

function fixture(amount = 5000n, reserve = 2039280n, slot = 123456) {
  const ata = "EZjHMWmqMwdNkqzdE5x9RSRSDsmn3YtbvNbfXQoUMPVg";
  const token = new Uint8Array(165);
  token.set(keyBytes(MINT), 0);
  token.set(keyBytes(WALLET), 32);
  const view = new DataView(token.buffer);
  view.setBigUint64(64, amount, true);
  token[108] = 1;
  view.setUint32(109, 1, true);
  view.setBigUint64(113, reserve, true);
  const mint = new Uint8Array(82);
  mint[44] = 9;
  mint[45] = 1;
  const account = (owner, bytes, lamports) => ({
    owner, executable: false, lamports,
    data: [Buffer.from(bytes).toString("base64"), "base64"]
  });
  return {
    ata, slot,
    tokenAccountInfo: account(TOKEN, token, Number(amount + reserve)),
    mintAccountInfo: account(TOKEN, mint, 2039280)
  };
}

test("reports VERIFIED only for the shared V29 same-slot WSOL evidence", async () => {
  const f = fixture();
  let request;
  const report = await inspectAta({
    wallet: WALLET,
    rpcRequest: async (method, params) => {
      request = { method, params };
      return {
        result: {
          context: { slot: f.slot },
          value: [f.tokenAccountInfo, f.mintAccountInfo]
        }
      };
    }
  });

  assert.equal(report.status, "VERIFIED");
  assert.equal(report.ata, f.ata);
  assert.equal(report.amount, "5000");
  assert.equal(report.slot, f.slot);
  assert.equal(report.commitment, "confirmed");
  assert.equal(report.executionApproved, false);
  assert.equal(request.method, "getMultipleAccounts");
  assert.deepEqual(request.params, [
    [f.ata, MINT],
    { encoding: "base64", commitment: "confirmed" }
  ]);
});

test("reports ABSENT when the ATA is missing but the canonical mint is valid", async () => {
  const f = fixture();
  const report = await inspectAta({
    wallet: WALLET,
    rpcRequest: async () => ({
      result: { context: { slot: f.slot }, value: [null, f.mintAccountInfo] }
    })
  });
  assert.equal(report.status, "ABSENT");
  assert.equal(report.ata, f.ata);
  assert.equal(report.slot, f.slot);
  assert.equal(report.commitment, "confirmed");
  assert.equal(report.executionApproved, false);
});

test("rejects an absent ATA when the canonical mint is also missing", async () => {
  const report = await inspectAta({
    wallet: WALLET,
    rpcRequest: async () => ({
      result: { context: { slot: 123456 }, value: [null, null] }
    })
  });
  assert.equal(report.status, "REJECTED");
  assert.match(report.reason, /canonical WSOL mint account/);
});

test("fails closed when lamports and token amount disagree", async () => {
  const f = fixture();
  f.tokenAccountInfo.lamports += 1;
  const report = await inspectAta({
    wallet: WALLET,
    rpcRequest: async () => ({
      result: {
        context: { slot: f.slot },
        value: [f.tokenAccountInfo, f.mintAccountInfo]
      }
    })
  });
  assert.equal(report.status, "REJECTED");
  assert.match(report.reason, /lamports minus native rent-exempt reserve/);
});

test("fails closed when RPC context slot is missing", async () => {
  const f = fixture();
  const report = await inspectAta({
    wallet: WALLET,
    rpcRequest: async () => ({
      result: { context: {}, value: [f.tokenAccountInfo, f.mintAccountInfo] }
    })
  });
  assert.equal(report.status, "REJECTED");
  assert.match(report.reason, /context slot/);
});
