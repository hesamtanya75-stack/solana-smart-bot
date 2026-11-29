import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePoolVaultEvidence } from "../pool-vault-evidence.mjs";

const DEX_PROGRAM = "So11111111111111111111111111111111111111112";
const INPUT_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const OUTPUT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const POOL = "11111111111111111111111111111111";
const AUTHORITY = "Vote111111111111111111111111111111111111111";
const INPUT_VAULT = "SysvarRent111111111111111111111111111111111";
const OUTPUT_VAULT = "SysvarC1ock11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

function validEvidence() {
  return {
    programId: DEX_PROGRAM,
    inputMint: INPUT_MINT,
    outputMint: OUTPUT_MINT,
    pool: {
      address: POOL,
      ownerProgramId: DEX_PROGRAM,
      authority: AUTHORITY,
      commitment: "finalized",
      contextSlot: 500
    },
    vaults: [
      {
        address: INPUT_VAULT,
        ownerProgramId: TOKEN,
        mint: INPUT_MINT,
        authority: AUTHORITY,
        tokenProgramId: TOKEN,
        commitment: "finalized",
        contextSlot: 500
      },
      {
        address: OUTPUT_VAULT,
        ownerProgramId: TOKEN_2022,
        mint: OUTPUT_MINT,
        authority: AUTHORITY,
        tokenProgramId: TOKEN_2022,
        commitment: "finalized",
        contextSlot: 500
      }
    ]
  };
}

test("accepts internally consistent pool ownership and exact vault/mint relationships without approving CPI", () => {
  const result = evaluatePoolVaultEvidence(validEvidence());
  assert.equal(result.accepted, true);
  assert.equal(result.status, "structurally-consistent-unverified");
  assert.equal(result.poolOwnershipConsistent, true);
  assert.equal(result.vaultMintMatching, true);
  assert.equal(result.vaultAuthorityMatching, true);
  assert.equal(result.tokenProgramOwnershipMatching, true);
  assert.equal(result.contextSlot, 500);
  assert.equal(result.approved, false);
  assert.equal(result.poolStateLayoutVerified, false);
  assert.equal(result.authenticatedRpcProvenance, false);
  assert.equal(result.cpiVerification, false);
  assert.equal(result.semanticInstructionVerification, false);
});

test("rejects pool account owner that differs from the expected DEX program", () => {
  const input = validEvidence();
  input.pool.ownerProgramId = TOKEN;
  const result = evaluatePoolVaultEvidence(input);
  assert.equal(result.accepted, false);
  assert.match(result.reasons[0], /Pool account owner/);
});

test("rejects vaults whose mint set does not exactly match the swap mints", () => {
  const input = validEvidence();
  input.vaults[1].mint = INPUT_MINT;
  const result = evaluatePoolVaultEvidence(input);
  assert.equal(result.accepted, false);
  assert.match(result.reasons[0], /Vault mint set/);
});

test("rejects vault authority substitution and token-program ownership mismatch", () => {
  const wrongAuthority = validEvidence();
  wrongAuthority.vaults[0].authority = INPUT_MINT;
  assert.match(evaluatePoolVaultEvidence(wrongAuthority).reasons[0], /authority/);

  const wrongOwner = validEvidence();
  wrongOwner.vaults[0].ownerProgramId = TOKEN_2022;
  assert.match(evaluatePoolVaultEvidence(wrongOwner).reasons[0], /owner must match/);
});

test("requires one shared finalized context for pool and both vaults", () => {
  const stale = validEvidence();
  stale.vaults[1].contextSlot = 499;
  assert.match(evaluatePoolVaultEvidence(stale).reasons[0], /share one finalized RPC context/);

  const confirmedOnly = validEvidence();
  confirmedOnly.pool.commitment = "confirmed";
  assert.match(evaluatePoolVaultEvidence(confirmedOnly).reasons[0], /finalized RPC context/);
});

test("rejects aliased vaults, duplicate mints, and unsupported token programs", () => {
  const aliased = validEvidence();
  aliased.vaults[1].address = aliased.vaults[0].address;
  assert.match(evaluatePoolVaultEvidence(aliased).reasons[0], /addresses must be distinct/);

  const unsupported = validEvidence();
  unsupported.vaults[0].tokenProgramId = DEX_PROGRAM;
  unsupported.vaults[0].ownerProgramId = DEX_PROGRAM;
  assert.match(evaluatePoolVaultEvidence(unsupported).reasons[0], /supported SPL Token program/);
});

test("rejects accessors, hidden fields, and decorated vault arrays without invoking getters", () => {
  const accessor = validEvidence();
  let invoked = false;
  Object.defineProperty(accessor.pool, "authority", {
    enumerable: true,
    get() { invoked = true; throw new Error("must not execute"); }
  });
  assert.equal(evaluatePoolVaultEvidence(accessor).accepted, false);
  assert.equal(invoked, false);

  const hidden = validEvidence();
  Object.defineProperty(hidden.pool, "unreviewed", { value: true, enumerable: false });
  assert.equal(evaluatePoolVaultEvidence(hidden).accepted, false);

  const decorated = validEvidence();
  decorated.vaults.extra = "injected";
  assert.equal(evaluatePoolVaultEvidence(decorated).accepted, false);
});

test("never treats caller-supplied consistency metadata as authenticated on-chain proof", () => {
  const result = evaluatePoolVaultEvidence(validEvidence());
  assert.equal(result.poolStateLayoutVerified, false);
  assert.equal(result.authenticatedRpcProvenance, false);
  assert.equal(result.approved, false);
  assert.equal(result.cpiVerification, false);
  assert.equal(result.semanticInstructionVerification, false);
});
