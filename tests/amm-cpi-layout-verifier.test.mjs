import test from "node:test";
import assert from "node:assert/strict";
import { verifyAmmCpiAccountLayout } from "../amm-cpi-layout-verifier.js";

const keys = {
  raydium: "So11111111111111111111111111111111111111112",
  meteora: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  orca: "11111111111111111111111111111111"
};

function entries(rows, key) {
  return rows.map(([role, writable, signer, optional]) => ({
    role,
    present: true,
    pubkey: key,
    isWritable: writable,
    isSigner: signer
  }));
}

test("accepts an exact caller-mapped Raydium CLMM swap layout only", async () => {
  const manifest = (await import("../amm-idl-layouts.json", { with: { type: "json" } })).default;
  const rows = manifest.protocols.raydiumClmm.instructions.swap.accounts;
  const result = verifyAmmCpiAccountLayout({
    protocol: "raydiumClmm",
    instruction: "swap",
    programId: manifest.protocols.raydiumClmm.programId,
    accounts: entries(rows, keys.raydium)
  });
  assert.equal(result.ok, true);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.onchainReconciliation, "not-performed");
});

test("accepts Meteora DLMM optional accounts only when absence is explicit", async () => {
  const manifest = (await import("../amm-idl-layouts.json", { with: { type: "json" } })).default;
  const rows = manifest.protocols.meteoraDlmm.instructions.swap.accounts;
  const accounts = entries(rows, keys.meteora);
  accounts[1] = { role: rows[1][0], present: false, pubkey: null, isWritable: false, isSigner: false };
  accounts[9] = { role: rows[9][0], present: false, pubkey: null, isWritable: false, isSigner: false };
  assert.equal(verifyAmmCpiAccountLayout({
    protocol: "meteoraDlmm",
    instruction: "swap",
    programId: manifest.protocols.meteoraDlmm.programId,
    accounts
  }).ok, true);
});

test("accepts Orca Whirlpool optional memo omission only as an explicit placeholder", async () => {
  const manifest = (await import("../amm-idl-layouts.json", { with: { type: "json" } })).default;
  const rows = manifest.protocols.orcaWhirlpool.instructions.swap_v2.accounts;
  const accounts = entries(rows, keys.orca);
  accounts[2] = { role: rows[2][0], present: false, pubkey: null, isWritable: false, isSigner: false };
  assert.equal(verifyAmmCpiAccountLayout({
    protocol: "orcaWhirlpool",
    instruction: "swap_v2",
    programId: manifest.protocols.orcaWhirlpool.programId,
    accounts
  }).ok, true);
});

test("fails closed on wrong program, shifted role, privilege escalation, or missing required account", async () => {
  const manifest = (await import("../amm-idl-layouts.json", { with: { type: "json" } })).default;
  const protocol = manifest.protocols.raydiumClmm;
  const rows = protocol.instructions.swap.accounts;
  const good = entries(rows, keys.raydium);
  const cases = [
    { programId: keys.meteora, accounts: good },
    { programId: protocol.programId, accounts: good.map((x, i) => i === 0 ? { ...x, role: "wrong-role" } : x) },
    { programId: protocol.programId, accounts: good.map((x, i) => i === 2 ? { ...x, isWritable: false } : x) },
    { programId: protocol.programId, accounts: good.slice(0, -1) },
    { programId: protocol.programId, accounts: good.map((x, i) => i === 2 ? { ...x, pubkey: "not-a-public-key" } : x) }
  ];
  for (const item of cases) {
    assert.equal(verifyAmmCpiAccountLayout({
      protocol: "raydiumClmm",
      instruction: "swap",
      programId: item.programId,
      accounts: item.accounts
    }).ok, false);
  }
});

test("does not treat a provider's raw account list as an automatically mapped CPI slice", () => {
  assert.equal(verifyAmmCpiAccountLayout({
    protocol: "raydiumClmm",
    instruction: "swap",
    programId: "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK",
    accounts: []
  }).ok, false);
});

test("fails closed when unclassified dynamic remaining accounts are appended", async () => {
  const manifest = (await import("../amm-idl-layouts.json", { with: { type: "json" } })).default;
  const protocol = manifest.protocols.orcaWhirlpool;
  const rows = protocol.instructions.swap_v2.accounts;
  const base = entries(rows, keys.orca);
  const withUnclassifiedTail = [
    ...base,
    { role: "remaining_account_0", present: true, pubkey: keys.raydium, isWritable: true, isSigner: false }
  ];
  const result = verifyAmmCpiAccountLayout({
    protocol: "orcaWhirlpool",
    instruction: "swap_v2",
    programId: protocol.programId,
    accounts: withUnclassifiedTail
  });
  assert.equal(result.ok, false);
  assert.equal(result.execution, undefined);
});

test("fails closed for unknown protocols and instructions rather than accepting a caller map", () => {
  const accounts = [{ role: "account", present: true, pubkey: keys.raydium, isWritable: false, isSigner: false }];
  assert.equal(verifyAmmCpiAccountLayout({
    protocol: "unknownAmm",
    instruction: "swap",
    programId: keys.raydium,
    accounts
  }).ok, false);
  assert.equal(verifyAmmCpiAccountLayout({
    protocol: "orcaWhirlpool",
    instruction: "unknown_instruction",
    programId: "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",
    accounts
  }).ok, false);
});


test("contains exceptions from hostile top-level layout evidence", () => {
  const hostile = new Proxy({}, {
    get() { throw new Error("hostile layout input getter"); }
  });
  assert.doesNotThrow(() => verifyAmmCpiAccountLayout(hostile));
  assert.equal(verifyAmmCpiAccountLayout(hostile).ok, false);
});

test("contains exceptions from hostile nested account metadata", async () => {
  const manifest = (await import("../amm-idl-layouts.json", { with: { type: "json" } })).default;
  const protocol = manifest.protocols.raydiumClmm;
  const rows = protocol.instructions.swap.accounts;
  const accounts = entries(rows, keys.raydium);
  accounts[0] = new Proxy({}, {
    get() { throw new Error("hostile account role getter"); }
  });
  assert.doesNotThrow(() => verifyAmmCpiAccountLayout({
    protocol: "raydiumClmm",
    instruction: "swap",
    programId: protocol.programId,
    accounts
  }));
  assert.equal(verifyAmmCpiAccountLayout({
    protocol: "raydiumClmm",
    instruction: "swap",
    programId: protocol.programId,
    accounts
  }).ok, false);
});
