import test from "node:test";
import assert from "node:assert/strict";
import { parseSplMintBase } from "../spl-mint-account.mjs";

function mintBytes({ supply = 1000n, decimals = 6, mintAuthority = 0, freezeAuthority = 0, initialized = 1 } = {}) {
  const bytes = new Uint8Array(82);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, mintAuthority, true);
  view.setBigUint64(36, supply, true);
  bytes[44] = decimals;
  bytes[45] = initialized;
  view.setUint32(46, freezeAuthority, true);
  return bytes;
}

test("parses initialized SPL mint base state and exact supply", () => {
  assert.deepEqual(parseSplMintBase(mintBytes({
    supply: 900719925474099312345n, decimals: 9, mintAuthority: 1, freezeAuthority: 0
  })), {
    mintAuthority: true,
    freezeAuthority: false,
    supplyAmount: "900719925474099312345",
    decimals: 9
  });
});

test("rejects truncated and uninitialized mint accounts", () => {
  assert.throws(() => parseSplMintBase(new Uint8Array(81)), /truncated/);
  assert.throws(() => parseSplMintBase(mintBytes({ initialized: 0 })), /not initialized/);
});

test("rejects invalid authority option tags", () => {
  assert.throws(() => parseSplMintBase(mintBytes({ mintAuthority: 2 })), /option encoding/);
  assert.throws(() => parseSplMintBase(mintBytes({ freezeAuthority: 2 })), /option encoding/);
});
