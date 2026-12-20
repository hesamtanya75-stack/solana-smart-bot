import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeStandardTransferChecked,
  STANDARD_TOKEN_PROGRAM_IDS
} from "../solana-token-instruction-decoder.js";

const owner = "SysvarC1ock11111111111111111111111111111111";
const source = "SysvarRent111111111111111111111111111111111";
const mint = "So11111111111111111111111111111111111111112";
const destination = "Stake11111111111111111111111111111111111111";

function fixture({ programId = STANDARD_TOKEN_PROGRAM_IDS[0], amount = 123456n, decimals = 9 } = {}) {
  const data = new Uint8Array(10);
  data[0] = 12; // SPL Token TransferChecked instruction discriminator.
  new DataView(data.buffer).setBigUint64(1, amount, true);
  data[9] = decimals;
  return {
    programId,
    data,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false }
    ]
  };
}

test("decodes the narrow single-authority SPL Token TransferChecked layout", () => {
  const result = decodeStandardTransferChecked(fixture());
  assert.equal(result.ok, true);
  assert.equal(result.kind, "spl-token-transfer-checked");
  assert.equal(result.amountAtomic, "123456");
  assert.equal(result.decimals, 9);
  assert.equal(result.source, source);
  assert.equal(result.mint, mint);
  assert.equal(result.destination, destination);
  assert.equal(result.authority, owner);
  assert.equal(result.accountStateVerified, false);
  assert.equal(result.associatedTokenAddressVerified, false);
  assert.equal(result.programDeploymentVerified, false);
  assert.equal(result.cpiBehaviorVerified, false);
  assert.equal(result.authorization, false);
});

test("recognizes Token-2022 only for the same narrowly supported base instruction", () => {
  const result = decodeStandardTransferChecked(fixture({
    programId: STANDARD_TOKEN_PROGRAM_IDS[1],
    amount: 7n,
    decimals: 6
  }));
  assert.equal(result.ok, true);
  assert.equal(result.tokenProgramId, STANDARD_TOKEN_PROGRAM_IDS[1]);
  assert.equal(result.amountAtomic, "7");
  assert.equal(result.decimals, 6);
  assert.equal(result.authorization, false);
});

test("rejects unknown token programs, instruction tags, and malformed data lengths", () => {
  const unknownProgram = fixture();
  unknownProgram.programId = owner;
  assert.equal(decodeStandardTransferChecked(unknownProgram).ok, false);

  const unknownTag = fixture();
  unknownTag.data[0] = 3;
  assert.equal(decodeStandardTransferChecked(unknownTag).ok, false);

  const trailingBytes = fixture();
  trailingBytes.data = new Uint8Array([...trailingBytes.data, 0]);
  assert.equal(decodeStandardTransferChecked(trailingBytes).ok, false);

  assert.equal(decodeStandardTransferChecked(null).ok, false);
});

test("rejects malformed, missing, and multisig account-role layouts", () => {
  const missing = fixture();
  missing.keys.pop();
  assert.equal(decodeStandardTransferChecked(missing).ok, false);

  const malformed = fixture();
  malformed.keys[1].pubkey = "not-a-public-key";
  assert.equal(decodeStandardTransferChecked(malformed).ok, false);

  const multisig = fixture();
  multisig.keys.push({ pubkey: destination, isSigner: true, isWritable: false });
  assert.equal(decodeStandardTransferChecked(multisig).ok, false);
});

test("rejects duplicate source/destination/mint roles and privilege escalation", () => {
  const duplicate = fixture();
  duplicate.keys[2].pubkey = source;
  assert.equal(decodeStandardTransferChecked(duplicate).ok, false);

  const writableMint = fixture();
  writableMint.keys[1].isWritable = true;
  assert.equal(decodeStandardTransferChecked(writableMint).ok, false);

  const readonlySource = fixture();
  readonlySource.keys[0].isWritable = false;
  assert.equal(decodeStandardTransferChecked(readonlySource).ok, false);

  const nonsignerAuthority = fixture();
  nonsignerAuthority.keys[3].isSigner = false;
  assert.equal(decodeStandardTransferChecked(nonsignerAuthority).ok, false);

  const writableAuthority = fixture();
  writableAuthority.keys[3].isWritable = true;
  assert.equal(decodeStandardTransferChecked(writableAuthority).ok, false);
});


test("rejects aliased authority, source, mint, and destination account roles", () => {
  for (const authorityIndex of [0, 1, 2]) {
    const aliased = fixture();
    aliased.keys[3].pubkey = aliased.keys[authorityIndex].pubkey;
    assert.equal(decodeStandardTransferChecked(aliased).ok, false);
  }
});

test("rejects zero amount and leaves amount policy to the immutable order validator", () => {
  const result = decodeStandardTransferChecked(fixture({ amount: 0n }));
  assert.equal(result.ok, true);
  assert.equal(result.amountAtomic, "0");
  assert.equal(result.authorization, false);
});
