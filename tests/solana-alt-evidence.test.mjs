import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import alt from "../solana-alt-evidence.js";

const TABLE = "AddressLookupTab1e1111111111111111111111111";
const A = "11111111111111111111111111111111";
const B = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
function tableAccount({ owner = alt.ALT_PROGRAM_ID, deactivation = 0xffffffffffffffffn,
  lastExtended = 5n, startIndex = 0, addresses = [A, B], executable = false, lamports = 1000 } = {}) {
  const bytes = Buffer.alloc(56 + addresses.length * 32);
  bytes.writeBigUInt64LE(deactivation, 0);
  bytes.writeBigUInt64LE(lastExtended, 8);
  bytes[16] = startIndex;
  bytes.writeUInt32LE(0, 20); // no authority
  addresses.forEach((address, i) => {
    const decoded = decodeKey(address);
    Buffer.from(decoded).copy(bytes, 56 + i * 32);
  });
  return { owner, executable, lamports, data: [bytes.toString("base64"), "base64"] };
}
function decodeKey(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const c of value) n = n * 58n + BigInt(alphabet.indexOf(c));
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(x => parseInt(x, 16));
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  const bytes = new Uint8Array(zeroes + body.length);
  bytes.set(body, zeroes);
  assert.equal(bytes.length, 32);
  return bytes;
}

test("ALT decoder validates active on-chain table and resolves requested indexes", () => {
  const result = alt.decodeAddressLookupTableAccount(tableAccount(), 10, [0, 1]);
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.resolvedAddresses, [A, B]);
  assert.equal(result.tableAddressCount, 2);
});
test("ALT decoder rejects wrong program owner, deactivated table, and invalid executable metadata", () => {
  assert.equal(alt.decodeAddressLookupTableAccount(tableAccount({ owner: A }), 10, [0]).ok, false);
  assert.equal(alt.decodeAddressLookupTableAccount(tableAccount({ deactivation: 9n }), 10, [0]).ok, false);
  assert.equal(alt.decodeAddressLookupTableAccount(tableAccount({ executable: true }), 10, [0]).ok, false);
});
test("ALT decoder rejects malformed layout, duplicate addresses, and invalid indexes", () => {
  const malformed = tableAccount();
  malformed.data = [Buffer.alloc(57).toString("base64"), "base64"];
  assert.equal(alt.decodeAddressLookupTableAccount(malformed, 10, []).ok, false);
  assert.equal(alt.decodeAddressLookupTableAccount(tableAccount({ addresses: [A, A] }), 10, []).ok, false);
  assert.equal(alt.decodeAddressLookupTableAccount(tableAccount(), 10, [2]).ok, false);
  assert.equal(alt.decodeAddressLookupTableAccount(tableAccount(), 10, [0, 0]).ok, false);
});
test("ALT decoder rejects addresses appended in the current slot", () => {
  const result = alt.decodeAddressLookupTableAccount(tableAccount({ lastExtended: 10n, startIndex: 0 }), 10, [0]);
  assert.equal(result.ok, false);
  assert.match(result.reason, /not active until a later slot/);
});
test("ALT decoder rejects future extension slot and malformed metadata tags", () => {
  assert.equal(alt.decodeAddressLookupTableAccount(tableAccount({ lastExtended: 11n }), 10, []).ok, false);
  const badAuthority = tableAccount();
  const bytes = Buffer.from(badAuthority.data[0], "base64");
  bytes.writeUInt32LE(2, 20);
  badAuthority.data = [bytes.toString("base64"), "base64"];
  assert.equal(alt.decodeAddressLookupTableAccount(badAuthority, 10, []).ok, false);
});
test("ALT RPC fetch validates context, account presence, and returns confirmed evidence", async () => {
  const account = tableAccount();
  const result = await alt.fetchAndVerifyAddressLookupTable({
    tableAddress: TABLE, indexes: [1],
    rpcRequest: async (method, params) => {
      assert.equal(method, "getAccountInfo");
      assert.deepEqual(params, [TABLE, { encoding: "base64", commitment: "confirmed" }]);
      return { result: { context: { slot: 10 }, value: account } };
    }
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.source, "solana-json-rpc");
  assert.equal(result.resolvedAddresses[0], B);
});
test("ALT RPC fetch fails closed on missing account, slot, or transport", async () => {
  assert.equal((await alt.fetchAndVerifyAddressLookupTable({ tableAddress: TABLE, rpcRequest: async () => ({ result: { context: { slot: 10 }, value: null } }) })).ok, false);
  assert.equal((await alt.fetchAndVerifyAddressLookupTable({ tableAddress: TABLE, rpcRequest: async () => ({ result: { context: {}, value: tableAccount() } }) })).ok, false);
  assert.equal((await alt.fetchAndVerifyAddressLookupTable({ tableAddress: TABLE })).ok, false);
});
