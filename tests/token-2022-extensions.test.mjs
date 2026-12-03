import test from "node:test";
import assert from "node:assert/strict";
import { parseToken2022MintExtensions } from "../token-2022-extensions.mjs";

function mintWithExtensions(records, size = 180) {
  const bytes = new Uint8Array(size);
  bytes[165] = 1; // Token-2022 AccountType::Mint
  let offset = 166;
  for (const [type, value] of records) {
    bytes[offset] = type & 255;
    bytes[offset + 1] = type >>> 8;
    bytes[offset + 2] = value.length & 255;
    bytes[offset + 3] = value.length >>> 8;
    bytes.set(value, offset + 4);
    offset += 4 + value.length;
  }
  return bytes;
}

test("accepts a base Token-2022 mint without extensions", () => {
  assert.deepEqual(parseToken2022MintExtensions(new Uint8Array(82)), []);
});

test("parses valid mint TLV records and ignores zero padding", () => {
  const bytes = mintWithExtensions([[6, Uint8Array.of(1)], [14, Uint8Array.of(1, 2)]]);
  assert.deepEqual(parseToken2022MintExtensions(bytes), [6, 14]);
});

test("rejects truncated headers, truncated values, invalid account type and padding", () => {
  assert.throws(() => parseToken2022MintExtensions(new Uint8Array(120)), /header is truncated/);
  const shortValue = new Uint8Array(170);
  shortValue[165] = 1;
  shortValue[166] = 6;
  shortValue[168] = 3;
  assert.throws(() => parseToken2022MintExtensions(shortValue), /value is truncated/);
  const wrongAccountType = mintWithExtensions([]);
  wrongAccountType[165] = 2;
  assert.throws(() => parseToken2022MintExtensions(wrongAccountType), /not Mint/);
  const badPadding = mintWithExtensions([]);
  badPadding[90] = 1;
  assert.throws(() => parseToken2022MintExtensions(badPadding), /padding is malformed/);
});

test("surfaces unknown and account-only extension IDs for fail-closed policy handling", () => {
  assert.deepEqual(parseToken2022MintExtensions(mintWithExtensions([[29, Uint8Array.of(1)]])), [29]);
  assert.deepEqual(parseToken2022MintExtensions(mintWithExtensions([[2, Uint8Array.of(1)]])), [2]);
});

test("rejects duplicate extension IDs", () => {
  assert.throws(
    () => parseToken2022MintExtensions(mintWithExtensions([[6, Uint8Array.of(1)], [6, Uint8Array.of(2)]])),
    /duplicate/
  );
});
