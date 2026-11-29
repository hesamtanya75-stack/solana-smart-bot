import test from "node:test";
import assert from "node:assert/strict";
import { verifyRaydiumCpmmPoolVaultSnapshot } from "../raydium-cpmm-pool-vault-snapshot.mjs";
import { RAYDIUM_CPMM_PROGRAM_IDS } from "../raydium-cpmm-pool-state.mjs";

const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const DISCRIMINATOR = [0xf7, 0xed, 0xe3, 0xf5, 0xd7, 0xc3, 0xde, 0x46];

function decodeBase58(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const character of value) number = number * 58n + BigInt(alphabet.indexOf(character));
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  const zeroes = value.match(/^1*/)[0].length;
  return Uint8Array.from([...new Array(zeroes).fill(0), ...bytes]);
}

function poolData() {
  const data = new Uint8Array(637);
  data.set(DISCRIMINATOR);
  for (const [offset, byte] of [
    [8, 1], [40, 2], [72, 3], [104, 4], [136, 5],
    [168, 6], [200, 7]
  ]) data.set(new Uint8Array(32).fill(byte), offset);
  data.set(decodeBase58(TOKEN), 232);
  data.set(decodeBase58(TOKEN_2022), 264);
  data.set(new Uint8Array(32).fill(8), 296);
  data[328] = 254;
  data[329] = 0;
  return Buffer.from(data).toString("base64");
}

function rpcResponse(slot, owner, dataBase64) {
  return {
    jsonrpc: "2.0",
    id: 1,
    result: {
      context: { slot },
      value: {
        lamports: 1000000,
        owner,
        data: [dataBase64, "base64"],
        executable: false,
        rentEpoch: 400
      }
    }
  };
}

function snapshot({ token0Slot = 500, token1Slot = 500 } = {}) {
  return {
    cluster: "mainnet-beta",
    requestedCommitment: "finalized",
    poolStateAddress: "Vote111111111111111111111111111111111111111",
    poolStateResponse: rpcResponse(
      500,
      RAYDIUM_CPMM_PROGRAM_IDS["mainnet-beta"],
      poolData()
    ),
    token0VaultResponse: rpcResponse(token0Slot, TOKEN, Buffer.from(new Uint8Array(165)).toString("base64")),
    token1VaultResponse: rpcResponse(token1Slot, TOKEN_2022, Buffer.from(new Uint8Array(170)).toString("base64"))
  };
}

test("requires explicit finalized cluster and complete snapshot records", async () => {
  await assert.rejects(
    verifyRaydiumCpmmPoolVaultSnapshot({ ...snapshot(), requestedCommitment: "confirmed" }),
    /requested commitment finalized/
  );
  await assert.rejects(
    verifyRaydiumCpmmPoolVaultSnapshot({ ...snapshot(), extra: true }),
    /missing or unsupported fields/
  );
});

test("rejects pool and vault records from different RPC context slots", async () => {
  await assert.rejects(
    verifyRaydiumCpmmPoolVaultSnapshot(snapshot({ token1Slot: 501 })),
    /same RPC context slot/
  );
});

test("rejects a vault account owned by a different token program", async () => {
  const input = snapshot();
  input.token0VaultResponse.result.value.owner = TOKEN_2022;
  await assert.rejects(
    verifyRaydiumCpmmPoolVaultSnapshot(input),
    /expected program ID/
  );
});
