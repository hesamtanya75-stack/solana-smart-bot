import test from "node:test";
import assert from "node:assert/strict";
import { decodeStandardTransferChecked, STANDARD_TOKEN_PROGRAM_IDS } from "../solana-token-instruction-decoder.js";
import { bindTransferCheckedToIntent } from "../solana-token-intent-validator.js";

const fields = {
  tokenProgramId: STANDARD_TOKEN_PROGRAM_IDS[0],
  source: "SysvarRent111111111111111111111111111111111",
  mint: "So11111111111111111111111111111111111111112",
  destination: "Stake11111111111111111111111111111111111111",
  authority: "SysvarC1ock11111111111111111111111111111111",
  amountAtomic: "123456",
  decimals: 9
};

function decoded(overrides = {}) {
  const data = new Uint8Array(10);
  data[0] = 12;
  new DataView(data.buffer).setBigUint64(1, 123456n, true);
  data[9] = 9;
  return decodeStandardTransferChecked({
    programId: fields.tokenProgramId,
    data,
    keys: [
      { pubkey: fields.source, isSigner: false, isWritable: true },
      { pubkey: fields.mint, isSigner: false, isWritable: false },
      { pubkey: fields.destination, isSigner: false, isWritable: true },
      { pubkey: fields.authority, isSigner: true, isWritable: false }
    ],
    ...overrides
  });
}

test("binds exact TransferChecked fields to a frozen flat order intent", () => {
  const result = bindTransferCheckedToIntent(decoded(), Object.freeze({ ...fields }));
  assert.equal(result.ok, true);
  assert.equal(result.intentBindingVerified, true);
  assert.equal(result.matchedFields.length, 7);
  assert.equal(result.accountStateVerified, false);
  assert.equal(result.programDeploymentVerified, false);
  assert.equal(result.cpiBehaviorVerified, false);
  assert.equal(result.intentOriginAuthenticated, false);
  assert.equal(result.authorization, false);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});

test("rejects an unfrozen, incomplete, extended, or malformed intent", () => {
  assert.equal(bindTransferCheckedToIntent(decoded(), { ...fields }).ok, false);
  assert.equal(bindTransferCheckedToIntent(decoded(), Object.freeze({ ...fields, extra: true })).ok, false);
  const { authority, ...incomplete } = fields;
  assert.equal(bindTransferCheckedToIntent(decoded(), Object.freeze(incomplete)).ok, false);
  assert.equal(bindTransferCheckedToIntent(decoded(), Object.freeze({ ...fields, amountAtomic: "0" })).ok, false);
  assert.equal(bindTransferCheckedToIntent(decoded(), Object.freeze({ ...fields, decimals: 256 })).ok, false);
  assert.equal(bindTransferCheckedToIntent(decoded(), Object.freeze({ ...fields, source: "0".repeat(40) })).ok, false);
  assert.equal(bindTransferCheckedToIntent(decoded(), Object.freeze({ ...fields, mint: "not-a-solana-public-key" })).ok, false);
});

test("rejects every mismatched token program, role, amount, or decimal field", () => {
  for (const field of Object.keys(fields)) {
    const altered = { ...fields, [field]: field === "decimals" ? 8 :
      field === "amountAtomic" ? "123457" :
      field === "tokenProgramId" ? STANDARD_TOKEN_PROGRAM_IDS[1] :
      field === "source" ? fields.destination : fields.source };
    const result = bindTransferCheckedToIntent(decoded(), Object.freeze(altered));
    assert.equal(result.ok, false, field);
    assert.equal(result.authorization, false);
    assert.equal(result.signed, false);
    assert.equal(result.submitted, false);
  }
});

test("rejects unsuccessful or non-TransferChecked decoder output", () => {
  assert.equal(bindTransferCheckedToIntent({ ok: false }, Object.freeze({ ...fields })).ok, false);
  assert.equal(bindTransferCheckedToIntent({ ...decoded(), kind: "jupiter-swap" }, Object.freeze({ ...fields })).ok, false);
});
