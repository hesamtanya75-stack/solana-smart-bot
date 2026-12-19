import test from "node:test";
import assert from "node:assert/strict";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  ATA_SUPPORTED_TOKEN_PROGRAM_IDS,
  deriveAssociatedTokenAddress
} from "../solana-associated-token-address.js";

const owner = "11111111111111111111111111111111";
const mint = "So11111111111111111111111111111111111111112";
const classic = ATA_SUPPORTED_TOKEN_PROGRAM_IDS[0];
const token2022 = ATA_SUPPORTED_TOKEN_PROGRAM_IDS[1];

test("derives deterministic classic-token ATA using owner, token program, mint seeds", () => {
  const first = deriveAssociatedTokenAddress({ owner, mint, tokenProgramId: classic });
  const second = deriveAssociatedTokenAddress({ owner, mint, tokenProgramId: classic });

  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.address, second.address);
  assert.equal(first.bump, second.bump);
  assert.equal(first.owner, owner);
  assert.equal(first.mint, mint);
  assert.equal(first.tokenProgramId, classic);
  assert.equal(first.associatedTokenProgramId, ASSOCIATED_TOKEN_PROGRAM_ID);
  assert.equal(first.derivation, "owner-token-program-mint");
  assert.equal(first.accountExistenceVerified, false);
  assert.equal(first.mintProgramOwnershipVerified, false);
  assert.equal(first.accountStateVerified, false);
  assert.equal(first.authorization, false);
});

test("matches the canonical classic-token ATA reference vector", () => {
  const result = deriveAssociatedTokenAddress({
    owner: "11111111111111111111111111111111",
    mint: "So11111111111111111111111111111111111111112",
    tokenProgramId: classic
  });
  assert.equal(result.ok, true);
  assert.equal(result.address, "aqxoAhCwpy3oB1BpNw9hL1HdLYLgPpbPjzxDrrQj3Fs");
  assert.equal(result.bump, 254);
});

test("derives a distinct ATA when Token-2022 is selected for the same wallet and mint", () => {
  const classicAta = deriveAssociatedTokenAddress({ owner, mint, tokenProgramId: classic });
  const token2022Ata = deriveAssociatedTokenAddress({ owner, mint, tokenProgramId: token2022 });

  assert.equal(classicAta.ok, true);
  assert.equal(token2022Ata.ok, true);
  assert.notEqual(classicAta.address, token2022Ata.address);
  assert.equal(token2022Ata.tokenProgramId, token2022);
  assert.equal(token2022Ata.authorization, false);
});

test("rejects malformed keys and unsupported token program before returning an address", () => {
  for (const input of [
    {},
    { owner: "bad", mint, tokenProgramId: classic },
    { owner, mint: "bad", tokenProgramId: classic },
    { owner, mint, tokenProgramId: ASSOCIATED_TOKEN_PROGRAM_ID },
    { owner, mint, tokenProgramId: "11111111111111111111111111111111" },
    { owner, mint, tokenProgramId: null }
  ]) {
    const result = deriveAssociatedTokenAddress(input);
    assert.equal(result.ok, false);
    assert.equal(result.authorization, false);
    assert.equal("address" in result, false);
  }
});

test("does not silently default an omitted token program to classic SPL Token", () => {
  const result = deriveAssociatedTokenAddress({ owner, mint });
  assert.equal(result.ok, false);
  assert.match(result.reason, /unsupported token program/);
});

test("accepts a canonical 32-byte public key without assuming it is a wallet signer", () => {
  const result = deriveAssociatedTokenAddress({
    owner: "SysvarC1ock11111111111111111111111111111111",
    mint,
    tokenProgramId: classic
  });
  assert.equal(result.ok, true);
  assert.equal(result.authorization, false);
});
