import test from "node:test";
import assert from "node:assert/strict";
import token2022 from "../token-2022-extension-policy.js";

const OWNER = token2022.TOKEN_2022_PROGRAM_ID;
function tlv(type, value) {
  const out = new Uint8Array(4 + value.length);
  const view = new DataView(out.buffer);
  view.setUint16(0, type, true);
  view.setUint16(2, value.length, true);
  out.set(value, 4);
  return out;
}
function accountData(type, extension) {
  const out = new Uint8Array(166 + extension.length);
  out[165] = type;
  out.set(extension, 166);
  return out;
}
function feeConfig({ oldEpoch = 1n, oldBps = 100, oldMax = 100000n, newEpoch = 10n, newBps = 300, newMax = 1000000000000000n } = {}) {
  const value = new Uint8Array(108);
  const view = new DataView(value.buffer);
  view.setBigUint64(72, oldEpoch, true);
  view.setBigUint64(80, oldMax, true);
  view.setUint16(88, oldBps, true);
  view.setBigUint64(90, newEpoch, true);
  view.setBigUint64(98, newMax, true);
  view.setUint16(106, newBps, true);
  return value;
}

test("decodes TransferFeeConfig and chooses the newer schedule at its epoch", () => {
  const raw = accountData(1, tlv(1, feeConfig()));
  const decoded = token2022.decodeToken2022Account({ owner: OWNER, data: raw, kind: "mint" });
  assert.equal(decoded.ok, true, decoded.reason);
  assert.equal(decoded.supported, true);
  assert.equal(decoded.transferFeeConfig.older.basisPoints, 100);
  assert.equal(decoded.transferFeeConfig.newer.basisPoints, 300);
  const before = token2022.calculateTransferFee({ amount: "10000", epoch: "9", config: decoded.transferFeeConfig });
  const after = token2022.calculateTransferFee({ amount: "10000", epoch: "10", config: decoded.transferFeeConfig });
  assert.equal(before.feeAmount, "100");
  assert.equal(after.feeAmount, "300");
  assert.equal(after.netAmount, "9700");
});

test("ZOGE-sized 3% Token-2022 fee reconciles gross output to net output", () => {
  const raw = accountData(1, tlv(1, feeConfig({
    oldEpoch: 0n, oldBps: 100, oldMax: 1000000000000000n,
    newEpoch: 10n, newBps: 300, newMax: 1000000000000000n
  })));
  const decoded = token2022.decodeToken2022Account({ owner: OWNER, data: raw, kind: "mint" });
  assert.equal(decoded.ok, true, decoded.reason);

  const result = token2022.calculateTransferFee({
    amount: "43585080",
    epoch: "10",
    config: decoded.transferFeeConfig
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.feeAmount, "1307553");
  assert.equal(result.netAmount, "42277527");
  assert.equal(result.appliedEpoch, "10");
});

test("rounds transfer fee upward and respects maximum fee", () => {
  const raw = accountData(1, tlv(1, feeConfig({
    oldEpoch: 0n, oldBps: 1, oldMax: 7n,
    newEpoch: 99n, newBps: 1, newMax: 7n
  })));
  const decoded = token2022.decodeToken2022Account({ owner: OWNER, data: raw, kind: "mint" });
  assert.equal(decoded.ok, true, decoded.reason);
  const config = decoded.transferFeeConfig;
  const rounded = token2022.calculateTransferFee({ amount: "1", epoch: "0", config });
  assert.equal(rounded.feeAmount, "1");
  const capped = token2022.calculateTransferFee({ amount: "100000", epoch: "0", config });
  assert.equal(capped.feeAmount, "7");
  assert.equal(capped.netAmount, "99993");
});

test("decodes the 8-byte TransferFeeAmount account extension", () => {
  const value = new Uint8Array(8);
  new DataView(value.buffer).setBigUint64(0, 47n, true);
  const decoded = token2022.decodeToken2022Account({ owner: OWNER, data: accountData(2, tlv(2, value)), kind: "account" });
  assert.equal(decoded.ok, true, decoded.reason);
  assert.equal(decoded.supported, true);
  assert.equal(decoded.transferFeeAmount, "47");
});

function metadataString(value) {
  const encoded = new TextEncoder().encode(value);
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, encoded.length, true);
  return new Uint8Array([...length, ...encoded]);
}

test("decodes MetadataPointer and TokenMetadata but keeps both fail-closed", () => {
  const pointer = new Uint8Array(64);
  pointer.set(new Uint8Array(32).fill(7), 32);
  const name = metadataString("ZOGE");
  const symbol = metadataString("ZOGE");
  const uri = metadataString("https://example.invalid/metadata");
  const count = new Uint8Array(4);
  const metadata = new Uint8Array([
    ...new Uint8Array(32), ...new Uint8Array(32).fill(9),
    ...name, ...symbol, ...uri, ...count
  ]);
  const decoded = token2022.decodeToken2022Account({
    owner: OWNER,
    data: accountData(1, new Uint8Array([...tlv(18, pointer), ...tlv(19, metadata)])),
    kind: "mint"
  });
  assert.equal(decoded.ok, true, decoded.reason);
  assert.equal(decoded.supported, false);
  assert.deepEqual(decoded.unsupportedExtensionTypes, [18, 19]);
  assert.equal(decoded.metadataPointer.authorityHex, null);
  assert.equal(decoded.metadataPointer.metadataAddressHex, "07".repeat(32));
  assert.equal(decoded.tokenMetadata.name, "ZOGE");
  assert.equal(decoded.tokenMetadata.symbol, "ZOGE");
  assert.equal(decoded.tokenMetadata.mintHex, "09".repeat(32));
  assert.deepEqual(decoded.tokenMetadata.additionalMetadata, []);
});

test("rejects malformed MetadataPointer and TokenMetadata layouts", () => {
  assert.equal(token2022.decodeToken2022Account({
    owner: OWNER, data: accountData(1, tlv(18, new Uint8Array(63))), kind: "mint"
  }).ok, false);
  const malformedMetadata = new Uint8Array([
    ...new Uint8Array(64), 255, 255, 255, 127
  ]);
  assert.equal(token2022.decodeToken2022Account({
    owner: OWNER, data: accountData(1, tlv(19, malformedMetadata)), kind: "mint"
  }).ok, false);
});

test("accepts metadata only when both extensions bind to the mint", () => {
  const self = "09".repeat(32);
  const pointer = byte => tlv(18, new Uint8Array([...new Uint8Array(32), ...new Uint8Array(32).fill(byte)]));
  const metadata = byte => tlv(19, new Uint8Array([
    ...new Uint8Array(32), ...new Uint8Array(32).fill(byte),
    ...metadataString("A"), ...metadataString("A"), ...metadataString("u"), 0, 0, 0, 0
  ]));
  const run = (entries, mintAddressHex = self) => token2022.decodeToken2022Account({
    owner: OWNER, kind: "mint", mintAddressHex, data: accountData(1, new Uint8Array(entries.flatMap(e => [...e])))
  }).supported;
  assert.equal(run([pointer(9), metadata(9)]), true);
  assert.equal(run([pointer(7), metadata(9)]), false);
  assert.equal(run([pointer(9), metadata(7)]), false);
  assert.equal(run([pointer(9)]), false);
  assert.equal(run([metadata(9)]), false);
  assert.equal(run([pointer(9), metadata(9)], "08".repeat(32)), false);
  assert.equal(run([pointer(9), metadata(9), tlv(14, new Uint8Array(64))]), false);
});

test("accepts only an empty ImmutableOwner on token accounts", () => {
  const run = (kind, type, length) => token2022.decodeToken2022Account({
    owner: OWNER, kind, data: accountData(type, tlv(7, new Uint8Array(length)))
  });
  assert.equal(run("account", 2, 0).supported, true);
  assert.equal(run("account", 2, 1).ok, false);
  assert.equal(run("mint", 1, 0).supported, false);
});

test("parses but does not approve unknown extensions", () => {
  const decoded = token2022.decodeToken2022Account({ owner: OWNER, data: accountData(1, tlv(18, new Uint8Array(64))), kind: "mint" });
  assert.equal(decoded.ok, true);
  assert.equal(decoded.supported, false);
  assert.deepEqual(decoded.unsupportedExtensionTypes, [18]);
});

test("rejects wrong owner, wrong account type, malformed TLV, and duplicate extensions", () => {
  const valid = accountData(2, tlv(2, new Uint8Array(8)));
  assert.equal(token2022.decodeToken2022Account({ owner: "11111111111111111111111111111111", data: valid, kind: "account" }).ok, false);
  assert.equal(token2022.decodeToken2022Account({ owner: OWNER, data: valid, kind: "mint" }).ok, false);
  assert.equal(token2022.decodeToken2022Account({ owner: OWNER, data: accountData(2, new Uint8Array([2, 0, 9, 0, 1])), kind: "account" }).ok, false);
  assert.equal(token2022.decodeToken2022Account({ owner: OWNER, data: accountData(2, new Uint8Array([...tlv(2, new Uint8Array(8)), ...tlv(2, new Uint8Array(8))])), kind: "account" }).ok, false);
});

test("rejects malformed fee configuration and non-canonical or out-of-range amounts", () => {
  const malformed = accountData(1, tlv(1, new Uint8Array(107)));
  assert.equal(token2022.decodeToken2022Account({ owner: OWNER, data: malformed, kind: "mint" }).ok, false);
  const forgedConfig = {
    older: { epoch: "0", maximumFee: "10", basisPoints: 100 },
    newer: { epoch: "1", maximumFee: "10", basisPoints: 100 }
  };
  assert.equal(token2022.calculateTransferFee({ amount: "10", epoch: "0", config: forgedConfig }).ok, false);
  const invalidBps = accountData(1, tlv(1, feeConfig({ oldBps: 10001 })));
  assert.equal(token2022.decodeToken2022Account({ owner: OWNER, data: invalidBps, kind: "mint" }).ok, false);
  const valid = token2022.decodeToken2022Account({
    owner: OWNER, data: accountData(1, tlv(1, feeConfig())), kind: "mint"
  });
  assert.equal(token2022.calculateTransferFee({ amount: "01", epoch: "0", config: valid.transferFeeConfig }).ok, false);
  assert.equal(token2022.calculateTransferFee({ amount: "18446744073709551616", epoch: "0", config: valid.transferFeeConfig }).ok, false);
});
