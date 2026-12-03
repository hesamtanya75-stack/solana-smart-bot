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

function encodeBase58(bytes) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) | BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    encoded = alphabet[Number(number % 58n)] + encoded;
    number /= 58n;
  }
  let zeroes = 0;
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  return "1".repeat(zeroes) + encoded;
}

function observationData(poolId) {
  const data = new Uint8Array(4075);
  data.set([0x7a, 0xae, 0xc5, 0x35, 0x81, 0x09, 0xa5, 0x84], 0);
  data[8] = 0;
  data.set(decodeBase58(poolId), 11);
  return Buffer.from(data).toString("base64");
}

function mintResponse(slot, owner, decimals, authority = null) {
  const data = new Uint8Array(82);
  const view = new DataView(data.buffer);
  view.setBigUint64(36, 987654321n, true);
  data[44] = decimals;
  data[45] = 1;
  if (authority) {
    view.setUint32(0, 1, true);
    data.set(decodeBase58(authority), 4);
  }
  return rpcResponse(slot, owner, Buffer.from(data).toString("base64"));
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
  data[330] = 9;
  data[331] = 6;
  data[332] = 6;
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
    token0VaultAddress: encodeBase58(new Uint8Array(32).fill(3)),
    token1VaultAddress: encodeBase58(new Uint8Array(32).fill(4)),
    token0MintAddress: encodeBase58(new Uint8Array(32).fill(6)),
    token1MintAddress: encodeBase58(new Uint8Array(32).fill(7)),
    lpMintAddress: encodeBase58(new Uint8Array(32).fill(5)),
    observationAddress: encodeBase58(new Uint8Array(32).fill(8)),
    poolStateResponse: rpcResponse(
      500,
      RAYDIUM_CPMM_PROGRAM_IDS["mainnet-beta"],
      poolData()
    ),
    token0VaultResponse: rpcResponse(token0Slot, TOKEN, Buffer.from(new Uint8Array(165)).toString("base64")),
    token1VaultResponse: rpcResponse(token1Slot, TOKEN_2022, Buffer.from(new Uint8Array(170)).toString("base64")),
    token0MintResponse: mintResponse(500, TOKEN, 6),
    token1MintResponse: mintResponse(500, TOKEN_2022, 6),
    lpMintResponse: mintResponse(500, TOKEN, 9),
    observationResponse: rpcResponse(500, RAYDIUM_CPMM_PROGRAM_IDS["mainnet-beta"], observationData("Vote111111111111111111111111111111111111111"))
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

test("pool-vault snapshot consumes one descriptor snapshot without Proxy get-trap reads", async () => {
  let getTrapReads = 0;
  const proxy = new Proxy(snapshot(), {
    get(target, property, receiver) {
      getTrapReads++;
      return Reflect.get(target, property, receiver);
    }
  });
  await assert.rejects(
    verifyRaydiumCpmmPoolVaultSnapshot(proxy)
  );
  assert.equal(getTrapReads, 0);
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


test("accepts a complete matching pool/vault fixture while keeping trust and approval false", async () => {
  const { findSolanaProgramAddress } = await import("../raydium-cpmm-pda.mjs");
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const encodeBase58 = bytes => {
    let number = 0n;
    for (const byte of bytes) number = (number << 8n) | BigInt(byte);
    let encoded = "";
    while (number > 0n) {
      encoded = alphabet[Number(number % 58n)] + encoded;
      number /= 58n;
    }
    let zeroes = 0;
    while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
    return "1".repeat(zeroes) + encoded;
  };
  const token0Bytes = new Uint8Array(32).fill(1);
  const token1Bytes = new Uint8Array(32).fill(2);
  const mint0 = encodeBase58(token0Bytes);
  const mint1 = encodeBase58(token1Bytes);
  const poolAddress = "Vote111111111111111111111111111111111111111";
  const programId = RAYDIUM_CPMM_PROGRAM_IDS["mainnet-beta"];
  const auth = await findSolanaProgramAddress(
    [new TextEncoder().encode("vault_and_lp_mint_auth_seed")], programId
  );
  const ammConfig = encodeBase58(new Uint8Array(32).fill(3));
  const vault0 = await findSolanaProgramAddress(
    [new TextEncoder().encode("pool_vault"), decodeBase58(poolAddress), token0Bytes], programId
  );
  const vault1 = await findSolanaProgramAddress(
    [new TextEncoder().encode("pool_vault"), decodeBase58(poolAddress), token1Bytes], programId
  );
  const lpMint = await findSolanaProgramAddress(
    [new TextEncoder().encode("pool_lp_mint"), decodeBase58(poolAddress)], programId
  );
  const observation = await findSolanaProgramAddress(
    [new TextEncoder().encode("observation"), decodeBase58(poolAddress)], programId
  );
  const data = new Uint8Array(637);
  data.set(DISCRIMINATOR);
  const putKey = (offset, key) => data.set(key, offset);
  putKey(8, decodeBase58(ammConfig));
  putKey(40, new Uint8Array(32).fill(4));
  putKey(72, decodeBase58(vault0.address));
  putKey(104, decodeBase58(vault1.address));
  putKey(136, decodeBase58(lpMint.address));
  putKey(168, token0Bytes);
  putKey(200, token1Bytes);
  putKey(232, decodeBase58(TOKEN));
  putKey(264, decodeBase58(TOKEN_2022));
  putKey(296, decodeBase58(observation.address));
  data[328] = auth.bump;
  data[329] = 0;
  data[330] = 9;
  data[331] = 6;
  data[332] = 8;
  const poolResponse = rpcResponse(700, programId, Buffer.from(data).toString("base64"));

  const tokenAccount = (mintBytes, amount, extended) => {
    const account = new Uint8Array(extended ? 170 : 165);
    account.set(mintBytes, 0);
    account.set(decodeBase58(auth.address), 32);
    new DataView(account.buffer).setBigUint64(64, BigInt(amount), true);
    account[108] = 1;
    if (extended) account[165] = 2;
    return Buffer.from(account).toString("base64");
  };
  const request = {
    cluster: "mainnet-beta",
    requestedCommitment: "finalized",
    poolStateAddress: poolAddress,
    token0VaultAddress: vault0.address,
    token1VaultAddress: vault1.address,
    token0MintAddress: mint0,
    token1MintAddress: mint1,
    lpMintAddress: lpMint.address,
    observationAddress: observation.address,
    poolStateResponse: poolResponse,
    token0VaultResponse: rpcResponse(700, TOKEN, tokenAccount(token0Bytes, 123, false)),
    token1VaultResponse: rpcResponse(700, TOKEN_2022, tokenAccount(token1Bytes, 456, true)),
    token0MintResponse: mintResponse(700, TOKEN, 6),
    token1MintResponse: mintResponse(700, TOKEN_2022, 8),
    lpMintResponse: mintResponse(700, TOKEN, 9, auth.address),
    observationResponse: rpcResponse(700, programId, observationData(poolAddress))
  };
  await assert.rejects(
    verifyRaydiumCpmmPoolVaultSnapshot({ ...request, token0VaultAddress: mint0 }),
    /Caller-declared vault and mint addresses/
  );
  await assert.rejects(
    verifyRaydiumCpmmPoolVaultSnapshot({
      ...request,
      token0MintResponse: mintResponse(700, TOKEN, 7)
    }),
    /Token-0 mint decimals/
  );
  await assert.rejects(
    verifyRaydiumCpmmPoolVaultSnapshot({
      ...request,
      lpMintResponse: mintResponse(700, TOKEN, 9)
    }),
    /LP mint authority/
  );
  await assert.rejects(
    verifyRaydiumCpmmPoolVaultSnapshot({
      ...request,
      observationResponse: rpcResponse(700, programId, observationData("SysvarRent111111111111111111111111111111111"))
    }),
    /pool ID does not match/
  );

  const mismatchedPoolBytes = Buffer.from(poolResponse.result.value.data[0], "base64");
  mismatchedPoolBytes.set(new Uint8Array(32).fill(10), 72);
  await assert.rejects(
    verifyRaydiumCpmmPoolVaultSnapshot({
      ...request,
      token0VaultAddress: encodeBase58(new Uint8Array(32).fill(10)),
      poolStateResponse: rpcResponse(700, programId, mismatchedPoolBytes.toString("base64"))
    }),
    /mandatory Raydium vault, LP mint, or observation PDAs/
  );

  const raceInput = {
    ...request,
    token0VaultResponse: rpcResponse(700, TOKEN, tokenAccount(token0Bytes, 123, false))
  };
  const pendingSnapshot = verifyRaydiumCpmmPoolVaultSnapshot(raceInput);
  // Mutate the caller-owned RPC envelope while async PDA derivation is pending.
  raceInput.token0VaultResponse.result.value.data[0] =
    tokenAccount(token0Bytes, 999, false);
  const raceResult = await pendingSnapshot;
  assert.equal(raceResult.token0VaultAmountAtomic, "123",
    "all caller-supplied RPC envelopes must be snapshotted before the first await");

  const result = await verifyRaydiumCpmmPoolVaultSnapshot(request);

  assert.equal(result.status, "raydium-cpmm-pool-vault-snapshot-consistent-unverified");
  assert.equal(result.sameContextSlot, true);
  assert.equal(result.authorityPdaMatches, true);
  assert.equal(result.token0VaultPdaMatches, true);
  assert.equal(result.token1VaultPdaMatches, true);
  assert.equal(result.lpMintPdaMatches, true);
  assert.equal(result.observationPdaMatches, true);
  assert.equal(result.allDerivedVaultPdasMatch, true);
  assert.equal(result.allVaultBaseContentsMatch, true);
  assert.equal(result.token0VaultAmountAtomic, "123");
  assert.equal(result.token1VaultAmountAtomic, "456");
  assert.equal(result.token0MintDecimals, 6);
  assert.equal(result.token1MintDecimals, 8);
  assert.equal(result.lpMintDecimals, 9);
  assert.equal(result.lpMintAuthorityMatchesDerivedAuthority, true);
  assert.equal(result.lpMintFreezeAuthorityAbsent, true);
  assert.equal(result.observationAccountContentsDecoded, true);
  assert.equal(result.observationPoolIdMatches, true);
  assert.equal(result.observationInitialized, false);
  assert.equal(result.observationIndex, 0);
  assert.equal(result.finalizedCommitmentIndependentlyVerified, false);
  assert.equal(result.rpcProviderAuthenticated, false);
  assert.equal(result.approved, false);
});
