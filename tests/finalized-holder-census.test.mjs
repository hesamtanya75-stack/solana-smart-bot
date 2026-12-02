import test from "node:test";
import assert from "node:assert/strict";
import { validateFinalizedHolderCensusSnapshot } from "../finalized-holder-census.mjs";

const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const MINT = key(33);

function base58Bytes(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const char of value) number = number * 58n + BigInt(alphabet.indexOf(char));
  const bytes = [];
  while (number > 0n) { bytes.unshift(Number(number & 255n)); number >>= 8n; }
  let zeros = 0;
  while (value[zeros] === "1") zeros++;
  return Uint8Array.from([...new Array(zeros).fill(0), ...bytes]);
}
function base64(bytes) { return Buffer.from(bytes).toString("base64"); }
function key(seed) {
  const bytes = new Uint8Array(32);
  bytes[31] = seed;
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) | BigInt(byte);
  let encoded = "";
  while (number > 0n) { encoded = alphabet[Number(number % 58n)] + encoded; number /= 58n; }
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  return "1".repeat(zeros) + encoded;
}
function writeU64(bytes, offset, value) {
  let current = BigInt(value);
  for (let i = 0; i < 8; i++) { bytes[offset + i] = Number(current & 255n); current >>= 8n; }
}
function fixture(slot = 900) {
  const authorityA = key(4), authorityB = key(5);
  const mintBytes = new Uint8Array(82);
  writeU64(mintBytes, 36, 1000n);
  mintBytes[44] = 9;
  mintBytes[45] = 1;
  const account = (owner, amount) => {
    const bytes = new Uint8Array(165);
    bytes.set(base58Bytes(MINT), 0);
    bytes.set(base58Bytes(owner), 32);
    writeU64(bytes, 64, amount);
    bytes[108] = 1;
    return { owner: TOKEN_PROGRAM_ID, executable: false, lamports: 2039280,
      space: 165, data: [base64(bytes), "base64"] };
  };
  return {
    mint: MINT,
    tokenProgramId: TOKEN_PROGRAM_ID,
    programAccountsResult: { context: { slot }, value: [
      { pubkey: key(6), account: account(authorityA, 600n) },
      { pubkey: key(7), account: account(authorityB, 400n) }
    ] },
    mintAccountResult: { context: { slot }, value: {
      owner: TOKEN_PROGRAM_ID, executable: false, lamports: 1461600,
      data: [base64(mintBytes), "base64"]
    } },
    tokenSupplyResult: { context: { slot }, value: { amount: "1000", decimals: 9, uiAmount: 0.000001 } }
  };
}

test("finalized holder census parser accepts exact-slot legacy SPL token evidence without enabling production trust", () => {
  const result = validateFinalizedHolderCensusSnapshot(fixture());
  assert.equal(result.status, "validated-finalized-rpc-observation");
  assert.equal(result.snapshotCoherent, true);
  assert.equal(result.holderConcentrationEvidenceUsable, true);
  assert.equal(result.productionTrustEnabled, false);
  assert.equal(result.contextSlot, 900);
  assert.equal(result.tokenAccountCount, 2);
  assert.equal(result.positiveBalanceOwnerCount, 2);
  assert.equal(result.totalSupplyRaw, "1000");
  assert.equal(result.totalAccountBalanceRaw, "1000");
  assert.equal(result.topTenOwnerConcentrationPct, 100);
  assert.ok(Object.isFrozen(result));
});

test("finalized holder census binds mint and freeze authority decisions to its exact slot", () => {
  const mintAuthority = fixture();
  const mintBytes = Buffer.from(mintAuthority.mintAccountResult.value.data[0], "base64");
  mintBytes.writeUInt32LE(1, 0);
  mintBytes.set(base58Bytes(key(44)), 4);
  mintAuthority.mintAccountResult.value.data[0] = base64(mintBytes);
  const mintAuthorityResult = validateFinalizedHolderCensusSnapshot(mintAuthority);
  assert.equal(mintAuthorityResult.mintAuthority, key(44));
  assert.equal(mintAuthorityResult.mintAuthoritySafe, false);
  assert.equal(mintAuthorityResult.freezeAuthoritySafe, true);

  const freezeAuthority = fixture();
  const freezeBytes = Buffer.from(freezeAuthority.mintAccountResult.value.data[0], "base64");
  freezeBytes.writeUInt32LE(1, 46);
  freezeBytes.set(base58Bytes(key(45)), 50);
  freezeAuthority.mintAccountResult.value.data[0] = base64(freezeBytes);
  const freezeAuthorityResult = validateFinalizedHolderCensusSnapshot(freezeAuthority);
  assert.equal(freezeAuthorityResult.mintAuthoritySafe, true);
  assert.equal(freezeAuthorityResult.freezeAuthority, key(45));
  assert.equal(freezeAuthorityResult.freezeAuthoritySafe, false);

  const malformedOption = fixture();
  const malformedBytes = Buffer.from(malformedOption.mintAccountResult.value.data[0], "base64");
  malformedBytes.writeUInt32LE(2, 0);
  malformedOption.mintAccountResult.value.data[0] = base64(malformedBytes);
  assert.throws(
    () => validateFinalizedHolderCensusSnapshot(malformedOption),
    /invalid authority options/
  );

  const nonCanonicalEmpty = fixture();
  const nonCanonicalBytes = Buffer.from(nonCanonicalEmpty.mintAccountResult.value.data[0], "base64");
  nonCanonicalBytes[4] = 1;
  nonCanonicalEmpty.mintAccountResult.value.data[0] = base64(nonCanonicalBytes);
  assert.throws(
    () => validateFinalizedHolderCensusSnapshot(nonCanonicalEmpty),
    /non-canonical empty mint authority/
  );
});

test("finalized holder census parser fails closed on any exact-slot mismatch", () => {
  const input = fixture();
  input.tokenSupplyResult.context.slot = 901;
  assert.throws(() => validateFinalizedHolderCensusSnapshot(input), /context slots do not match exactly/);
});

test("finalized holder census parser fails closed on duplicate accounts and supply mismatch", () => {
  const duplicate = fixture();
  duplicate.programAccountsResult.value.push(duplicate.programAccountsResult.value[0]);
  assert.throws(() => validateFinalizedHolderCensusSnapshot(duplicate), /duplicate account address/);
  const mismatch = fixture();
  mismatch.tokenSupplyResult.value.amount = "999";
  assert.throws(() => validateFinalizedHolderCensusSnapshot(mismatch), /supply\/decimals do not reconcile/);
});

test("finalized holder census parser rejects Token-2022 and unsupported token-account extensions", () => {
  const token2022 = fixture();
  token2022.tokenProgramId = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  assert.throws(() => validateFinalizedHolderCensusSnapshot(token2022), /Only a canonical mint owned/);
  const extended = fixture();
  extended.programAccountsResult.value[0].account.data[0] = base64(new Uint8Array(166));
  assert.throws(() => validateFinalizedHolderCensusSnapshot(extended), /unsupported byte length/);
});


test("finalized holder census parser rejects malformed mint initialization, decimals, and context envelopes", () => {
  const uninitialized = fixture();
  const mintBytes = Buffer.from(uninitialized.mintAccountResult.value.data[0], "base64");
  mintBytes[45] = 0;
  uninitialized.mintAccountResult.value.data[0] = base64(mintBytes);
  assert.throws(() => validateFinalizedHolderCensusSnapshot(uninitialized), /uninitialized or has zero supply/);

  const wrongDecimals = fixture();
  wrongDecimals.tokenSupplyResult.value.decimals = 8;
  assert.throws(() => validateFinalizedHolderCensusSnapshot(wrongDecimals), /supply\/decimals do not reconcile/);

  const missingContext = fixture();
  delete missingContext.programAccountsResult.context;
  assert.throws(() => validateFinalizedHolderCensusSnapshot(missingContext), /missing context/);
});

test("finalized holder census parser rejects wrong-mint, uninitialized, malformed, and non-token accounts", () => {
  const wrongMint = fixture();
  const wrongMintBytes = Buffer.from(wrongMint.programAccountsResult.value[0].account.data[0], "base64");
  wrongMintBytes.fill(0, 0, 32);
  wrongMint.programAccountsResult.value[0].account.data[0] = base64(wrongMintBytes);
  assert.throws(() => validateFinalizedHolderCensusSnapshot(wrongMint), /different mint/);

  const uninitialized = fixture();
  const uninitializedBytes = Buffer.from(uninitialized.programAccountsResult.value[0].account.data[0], "base64");
  uninitializedBytes[108] = 0;
  uninitialized.programAccountsResult.value[0].account.data[0] = base64(uninitializedBytes);
  assert.throws(() => validateFinalizedHolderCensusSnapshot(uninitialized), /uninitialized or invalid token account/);

  const wrongOwner = fixture();
  wrongOwner.programAccountsResult.value[0].account.owner = "11111111111111111111111111111111";
  assert.throws(() => validateFinalizedHolderCensusSnapshot(wrongOwner), /unsupported token-account envelope/);

  const malformedKey = fixture();
  malformedKey.programAccountsResult.value[0].pubkey = "not-a-key";
  assert.throws(() => validateFinalizedHolderCensusSnapshot(malformedKey), /malformed or duplicate account address/);
});

test("finalized holder census parser validates token-account COption tags and empty payloads", () => {
  const invalidDelegateTag = fixture();
  const invalidDelegateBytes = Buffer.from(invalidDelegateTag.programAccountsResult.value[0].account.data[0], "base64");
  invalidDelegateBytes.writeUInt32LE(2, 72);
  invalidDelegateTag.programAccountsResult.value[0].account.data[0] = base64(invalidDelegateBytes);
  assert.throws(
    () => validateFinalizedHolderCensusSnapshot(invalidDelegateTag),
    /invalid delegate option/
  );

  const nonCanonicalDelegateNone = fixture();
  const delegateBytes = Buffer.from(nonCanonicalDelegateNone.programAccountsResult.value[0].account.data[0], "base64");
  delegateBytes[76] = 1;
  nonCanonicalDelegateNone.programAccountsResult.value[0].account.data[0] = base64(delegateBytes);
  assert.throws(
    () => validateFinalizedHolderCensusSnapshot(nonCanonicalDelegateNone),
    /non-canonical empty delegate/
  );

  const invalidCloseAuthority = fixture();
  const closeBytes = Buffer.from(invalidCloseAuthority.programAccountsResult.value[0].account.data[0], "base64");
  closeBytes.writeUInt32LE(2, 129);
  invalidCloseAuthority.programAccountsResult.value[0].account.data[0] = base64(closeBytes);
  assert.throws(
    () => validateFinalizedHolderCensusSnapshot(invalidCloseAuthority),
    /invalid close authority option/
  );

  const delegatedWithoutAuthority = fixture();
  const delegatedBytes = Buffer.from(delegatedWithoutAuthority.programAccountsResult.value[0].account.data[0], "base64");
  writeU64(delegatedBytes, 121, 1n);
  delegatedWithoutAuthority.programAccountsResult.value[0].account.data[0] = base64(delegatedBytes);
  assert.throws(
    () => validateFinalizedHolderCensusSnapshot(delegatedWithoutAuthority),
    /delegated amount without a delegate/
  );
});

test("finalized holder census parser binds native-token option to the wrapped SOL mint", () => {
  const missingNativeOption = fixture();
  missingNativeOption.mint = "So11111111111111111111111111111111111111112";
  for (const row of missingNativeOption.programAccountsResult.value) {
    const bytes = Buffer.from(row.account.data[0], "base64");
    bytes.set(base58Bytes(missingNativeOption.mint), 0);
    row.account.data[0] = base64(bytes);
  }
  assert.throws(
    () => validateFinalizedHolderCensusSnapshot(missingNativeOption),
    /invalid native-token option for its mint/
  );

  const unexpectedNativeOption = fixture();
  unexpectedNativeOption.mint = key(90);
  unexpectedNativeOption.programAccountsResult.value.forEach(row => {
    const accountBytes = Buffer.from(row.account.data[0], "base64");
    accountBytes.set(base58Bytes(unexpectedNativeOption.mint), 0);
    accountBytes.writeUInt32LE(1, 109);
    writeU64(accountBytes, 113, 2_039_280n);
    row.account.data[0] = base64(accountBytes);
  });
  const mintAccountBytes = Buffer.from(unexpectedNativeOption.mintAccountResult.value.data[0], "base64");
  unexpectedNativeOption.mintAccountResult.value.data[0] = base64(mintAccountBytes);
  assert.throws(
    () => validateFinalizedHolderCensusSnapshot(unexpectedNativeOption),
    /invalid native-token option for its mint/
  );
});

test("finalized holder census parser rejects zero WSOL rent reserve and mismatched mint account space", () => {
  const zeroReserve = fixture();
  zeroReserve.mint = "So11111111111111111111111111111111111111112";
  for (const row of zeroReserve.programAccountsResult.value) {
    const bytes = Buffer.from(row.account.data[0], "base64");
    bytes.set(base58Bytes(zeroReserve.mint), 0);
    bytes.writeUInt32LE(1, 109);
    row.account.data[0] = base64(bytes);
  }
  assert.throws(
    () => validateFinalizedHolderCensusSnapshot(zeroReserve),
    /invalid native-token option for its mint/
  );

  const wrongMintSpace = fixture();
  wrongMintSpace.mintAccountResult.value.space = 83;
  assert.throws(
    () => validateFinalizedHolderCensusSnapshot(wrongMintSpace),
    /Mint account envelope is malformed/
  );
});

test("finalized holder census parser rejects unsupported account space and malformed mint account owner", () => {
  const wrongSpace = fixture();
  wrongSpace.programAccountsResult.value[0].account.space = 166;
  assert.throws(() => validateFinalizedHolderCensusSnapshot(wrongSpace), /unsupported token-account envelope/);

  const wrongMintOwner = fixture();
  wrongMintOwner.mintAccountResult.value.owner = "11111111111111111111111111111111";
  assert.throws(() => validateFinalizedHolderCensusSnapshot(wrongMintOwner), /Mint account envelope is malformed/);
});


test("finalized holder census rejects RPC accessors without invoking getters", () => {
  const contextAccessor = fixture();
  let invoked = false;
  Object.defineProperty(contextAccessor.programAccountsResult.context, "slot", {
    enumerable: true,
    get() { invoked = true; throw new Error("untrusted getter executed"); }
  });
  assert.throws(() => validateFinalizedHolderCensusSnapshot(contextAccessor), /accessor/);
  assert.equal(invoked, false);

  const rowAccessor = fixture();
  Object.defineProperty(rowAccessor.programAccountsResult.value[0], "pubkey", {
    enumerable: true,
    get() { invoked = true; throw new Error("untrusted getter executed"); }
  });
  assert.throws(() => validateFinalizedHolderCensusSnapshot(rowAccessor), /accessor/);
  assert.equal(invoked, false);

  const tupleAccessor = fixture();
  Object.defineProperty(tupleAccessor.programAccountsResult.value[0].account.data, "0", {
    enumerable: true,
    configurable: true,
    get() { invoked = true; throw new Error("untrusted getter executed"); }
  });
  assert.throws(() => validateFinalizedHolderCensusSnapshot(tupleAccessor), /accessor/);
  assert.equal(invoked, false);
});

test("finalized holder census rejects sparse and decorated RPC arrays", () => {
  const sparse = fixture();
  sparse.programAccountsResult.value[1] = undefined;
  delete sparse.programAccountsResult.value[1];
  assert.throws(() => validateFinalizedHolderCensusSnapshot(sparse), /dense and undecorated/);

  const decorated = fixture();
  decorated.mintAccountResult.value.data.extra = "unexpected";
  assert.throws(() => validateFinalizedHolderCensusSnapshot(decorated), /dense and undecorated/);
});


test("finalized holder census snapshots top-level input before reading fields", () => {
  const input = fixture();
  let getterCalls = 0;
  Object.defineProperty(input, "mint", {
    enumerable: true,
    configurable: true,
    get() {
      getterCalls++;
      return key(1);
    }
  });
  assert.throws(() => validateFinalizedHolderCensusSnapshot(input), /accessor/);
  assert.equal(getterCalls, 0);
});

test("finalized holder census rejects RPC response proxies whose inspection traps throw", () => {
  const input = fixture();
  input.programAccountsResult = new Proxy(input.programAccountsResult, {
    getPrototypeOf() { throw new Error("hostile RPC proxy"); }
  });
  assert.throws(() => validateFinalizedHolderCensusSnapshot(input), /hostile RPC proxy/);
});
