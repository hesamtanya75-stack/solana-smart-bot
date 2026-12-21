import test from "node:test";
import assert from "node:assert/strict";
import stage11 from "../solana-stage11-binding.js";

const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TABLE = "AddressLookupTab1e1111111111111111111111111";
const A = "SysvarRent111111111111111111111111111111111";
const B = "SysvarC1ock11111111111111111111111111111111";
const SIGNATURE = "1".repeat(64);
const U64_MAX = "18446744073709551615";

function fixture({ loadedWritable = [A], loadedReadonly = [B], lastExtendedSlot = "5",
  evidenceSlot = 11, cpiProgram = TOKEN, signature = SIGNATURE } = {}) {
  const transaction = {
    slot: 10,
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [SYSTEM, TOKEN],
        instructions: [{ programIdIndex: 0, accounts: [], data: "" }],
        addressTableLookups: [{
          accountKey: TABLE,
          writableIndexes: [0],
          readonlyIndexes: [1]
        }]
      }
    },
    meta: {
      err: null,
      loadedAddresses: { writable: loadedWritable, readonly: loadedReadonly },
      innerInstructions: [{
        index: 0,
        instructions: [{ programId: cpiProgram, accounts: [0], stackHeight: 2 }]
      }]
    }
  };
  const altEvidenceByTable = {
    [TABLE]: {
      ok: true,
      source: "solana-json-rpc",
      commitment: "confirmed",
      tableAddress: TABLE,
      slot: evidenceSlot,
      lastExtendedSlot,
      deactivationSlot: U64_MAX,
      addresses: [A, B]
    }
  };
  return { transaction, altEvidenceByTable };
}

test("Stage 11 binds ALT table indexes and loaded address ordering to one confirmed transaction", () => {
  const input = fixture();
  const result = stage11.verifyStage11Evidence({
    ...input, signature: SIGNATURE, allowedCpiProgramIds: [TOKEN], expectedCpiProgramIds: [TOKEN]
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.transactionSlot, 10);
  assert.deepEqual(result.alt.loadedWritableAddresses, [A]);
  assert.deepEqual(result.alt.loadedReadonlyAddresses, [B]);
  assert.deepEqual(result.cpi.observedProgramIds, [TOKEN]);
});

test("Stage 11 rejects loaded writable or readonly addresses that differ from ALT resolution", () => {
  const input = fixture({ loadedWritable: [B] });
  const result = stage11.bindAddressLookupTables(input);
  assert.equal(result.ok, false);
  assert.match(result.reason, /does not match resolved ALT addresses/);
});

test("Stage 11 rejects an ALT extended after the transaction slot or snapshot older than transaction", () => {
  const futureExtension = fixture({ lastExtendedSlot: "11" });
  assert.equal(stage11.bindAddressLookupTables(futureExtension).ok, false);
  const oldSnapshot = fixture({ evidenceSlot: 9 });
  assert.equal(stage11.bindAddressLookupTables(oldSnapshot).ok, false);
});

test("Stage 11 rejects mismatched table identity, missing evidence, and duplicate message keys", () => {
  const wrongTable = fixture();
  wrongTable.altEvidenceByTable[TABLE].tableAddress = SYSTEM;
  assert.equal(stage11.bindAddressLookupTables(wrongTable).ok, false);
  const missing = fixture();
  delete missing.altEvidenceByTable[TABLE];
  assert.equal(stage11.bindAddressLookupTables(missing).ok, false);
  const duplicate = fixture({ loadedReadonly: [SYSTEM] });
  assert.equal(stage11.bindAddressLookupTables(duplicate).ok, false);
});

test("Stage 11 rejects mismatched signature, unreviewed CPI, and unsuccessful transaction", () => {
  const wrongSignature = fixture();
  assert.equal(stage11.verifyStage11Evidence({
    ...wrongSignature, signature: "2".repeat(64), allowedCpiProgramIds: [TOKEN]
  }).ok, false);
  const wrongCpi = fixture({ cpiProgram: SYSTEM });
  assert.equal(stage11.verifyStage11Evidence({
    ...wrongCpi, signature: SIGNATURE, allowedCpiProgramIds: [TOKEN]
  }).ok, false);
  const failed = fixture();
  failed.transaction.meta.err = { InstructionError: [0, "failed"] };
  assert.equal(stage11.verifyStage11Evidence({
    ...failed, signature: SIGNATURE, allowedCpiProgramIds: [TOKEN]
  }).ok, false);
});

test("Stage 11 fails closed when ALT is deactivated or CPI allowlist is absent", () => {
  const inactive = fixture();
  inactive.altEvidenceByTable[TABLE].deactivationSlot = "9";
  assert.equal(stage11.bindAddressLookupTables(inactive).ok, false);
  const input = fixture();
  assert.equal(stage11.verifyStage11Evidence({
    ...input, signature: SIGNATURE, allowedCpiProgramIds: []
  }).ok, false);
});
