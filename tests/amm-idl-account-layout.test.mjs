import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const manifest = JSON.parse(await readFile(
  new URL("../amm-idl-layouts.json", import.meta.url),
  "utf8"
));

function accountRows(protocol, instruction) {
  return manifest.protocols[protocol].instructions[instruction].accounts;
}

test("all AMM IDL source pins are immutable and identify their program", () => {
  for (const [name, protocol] of Object.entries(manifest.protocols)) {
    assert.match(protocol.programId, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, name);
    assert.match(protocol.source.commit, /^[a-f0-9]{40}$/, name);
    if (protocol.source.blobSha) {
      assert.match(protocol.source.blobSha, /^[a-f0-9]{40}$/, name);
    }
    assert.ok(Object.keys(protocol.instructions).length > 0, name);
    assert.match(protocol.source.onchainReconciliation, /^not-performed;/, name);
    for (const [instructionName, instruction] of Object.entries(protocol.instructions)) {
      assert.equal(instruction.discriminator.length, 8, name + "." + instructionName);
      assert.ok(instruction.discriminator.every(n => Number.isInteger(n) && n >= 0 && n <= 255));
      assert.ok(instruction.accounts.length > 0);
      assert.equal(new Set(instruction.accounts.map(row => row[0])).size,
        instruction.accounts.length, name + "." + instructionName + " account names");
      for (const row of instruction.accounts) {
        assert.equal(row.length, 4);
        assert.equal(typeof row[0], "string");
        assert.equal(typeof row[1], "boolean", row[0] + " writable");
        assert.equal(typeof row[2], "boolean", row[0] + " signer");
        assert.equal(typeof row[3], "boolean", row[0] + " optional");
      }
    }
  }
});

test("Raydium CLMM swap and swap_v2 fixed account layouts match the pinned IDL", () => {
  assert.deepEqual(accountRows("raydiumClmm", "swap").map(x => x[0]), [
    "payer", "amm_config", "pool_state", "input_token_account", "output_token_account",
    "input_vault", "output_vault", "observation_state", "token_program", "tick_array"
  ]);
  assert.deepEqual(accountRows("raydiumClmm", "swap_v2").map(x => x[0]), [
    "payer", "amm_config", "pool_state", "input_token_account", "output_token_account",
    "input_vault", "output_vault", "observation_state", "token_program",
    "token_program_2022", "memo_program", "input_vault_mint", "output_vault_mint"
  ]);
  assert.deepEqual(accountRows("raydiumClmm", "swap_v2")[0], ["payer", false, true, false]);
  assert.deepEqual(accountRows("raydiumClmm", "swap_v2")[2], ["pool_state", true, false, false]);
  assert.deepEqual(accountRows("raydiumClmm", "swap_v2")[12], ["output_vault_mint", false, false, false]);
  assert.deepEqual(manifest.protocols.raydiumClmm.instructions.swap_v2.discriminator,
    [43, 4, 237, 11, 26, 201, 30, 98]);
});

test("Meteora DLMM swap and swap2 preserve optional-account positions", () => {
  assert.deepEqual(accountRows("meteoraDlmm", "swap").map(x => x[0]), [
    "lb_pair", "bin_array_bitmap_extension", "reserve_x", "reserve_y", "user_token_in",
    "user_token_out", "token_x_mint", "token_y_mint", "oracle", "host_fee_in", "user",
    "token_x_program", "token_y_program", "event_authority", "program"
  ]);
  assert.deepEqual(accountRows("meteoraDlmm", "swap2").map(x => x[0]), [
    "lb_pair", "bin_array_bitmap_extension", "reserve_x", "reserve_y", "user_token_in",
    "user_token_out", "token_x_mint", "token_y_mint", "oracle", "host_fee_in", "user",
    "token_x_program", "token_y_program", "memo_program", "event_authority", "program"
  ]);
  assert.deepEqual(accountRows("meteoraDlmm", "swap")[1],
    ["bin_array_bitmap_extension", true, false, true]);
  assert.deepEqual(accountRows("meteoraDlmm", "swap")[9], ["host_fee_in", true, false, true]);
  assert.deepEqual(accountRows("meteoraDlmm", "swap2")[10], ["user", false, true, false]);
  assert.deepEqual(manifest.protocols.meteoraDlmm.instructions.swap.discriminator,
    [248, 198, 158, 145, 225, 117, 135, 200]);
});

test("Orca Whirlpool swap_v2 matches the pinned generated account order and mutability", () => {
  assert.deepEqual(accountRows("orcaWhirlpool", "swap_v2").map(x => x[0]), [
    "token_program_a", "token_program_b", "memo_program", "token_authority", "whirlpool",
    "token_mint_a", "token_mint_b", "token_owner_account_a", "token_vault_a",
    "token_owner_account_b", "token_vault_b", "tick_array0", "tick_array1", "tick_array2",
    "oracle"
  ]);
  assert.deepEqual(accountRows("orcaWhirlpool", "swap_v2")[2],
    ["memo_program", false, false, true]);
  assert.deepEqual(accountRows("orcaWhirlpool", "swap_v2")[3],
    ["token_authority", false, true, false]);
  assert.deepEqual(accountRows("orcaWhirlpool", "swap_v2")[4],
    ["whirlpool", true, false, false]);
  assert.ok(accountRows("orcaWhirlpool", "swap_v2").slice(7).every(row => row[1] === true));
  assert.deepEqual(manifest.protocols.orcaWhirlpool.instructions.swap_v2.discriminator,
    [43, 4, 237, 11, 26, 201, 30, 98]);
});

test("the three IDLs do not authorize assigning Jupiter remaining accounts to AMM roles", () => {
  assert.match(manifest.purpose, /not proof that Jupiter remaining accounts map to a CPI invocation/);
  for (const protocol of Object.values(manifest.protocols)) {
    assert.ok(protocol.programId);
    assert.ok(protocol.source.commit);
  }
});
