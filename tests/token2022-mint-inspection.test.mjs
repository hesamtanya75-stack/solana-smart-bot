import test from "node:test";
import assert from "node:assert/strict";
import { mintDetails } from "../worker.js";

const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

function toBase64(bytes) {
  return btoa(String.fromCharCode(...bytes));
}

function mintAccount({ feeBps = 0, maximumFee = 0n, withheld = 0n, configAuthority = false, malformedLength = false } = {}) {
  const extensionLength = malformedLength ? 107 : 108;
  const bytes = new Uint8Array(166 + 4 + extensionLength);
  bytes[44] = 6;
  bytes[45] = 1;
  bytes[165] = 1; // Token-2022 AccountType::Mint.
  const view = new DataView(bytes.buffer);
  view.setUint16(166, 1, true); // ExtensionType::TransferFeeConfig.
  view.setUint16(168, extensionLength, true);
  const data = 170;
  if (configAuthority) bytes[data] = 1;
  view.setBigUint64(data + 64, withheld, true);
  view.setBigUint64(data + 80, maximumFee, true);
  view.setUint16(data + 88, feeBps, true);
  view.setBigUint64(data + 98, maximumFee, true);
  if (!malformedLength) view.setUint16(data + 106, feeBps, true);
  return { value: { owner: TOKEN_2022_PROGRAM, data: [toBase64(bytes), "base64"] } };
}

test("Token-2022 TransferFeeConfig is decoded with both fee schedules and withheld amount", () => {
  const details = mintDetails(mintAccount({
    feeBps: 150, maximumFee: 25n, withheld: 7n, configAuthority: true
  }));
  assert.equal(details.extensionsMalformed, false);
  assert.deepEqual(details.extensions, [1]);
  assert.equal(details.transferFeeConfig.configAuthorityPresent, true);
  assert.equal(details.transferFeeConfig.withheldAmountAtomic, "7");
  assert.deepEqual(details.transferFeeConfig.older, {
    epoch: "0", maximumFeeAtomic: "25", basisPoints: 150
  });
  assert.deepEqual(details.transferFeeConfig.newer, {
    epoch: "0", maximumFeeAtomic: "25", basisPoints: 150
  });
  assert.equal(details.transferFeeConfig.hasConfiguredFee, true);
});

test("Token-2022 transfer fee with zero rates is still flagged when its config authority can change it", () => {
  const details = mintDetails(mintAccount({ configAuthority: true }));
  assert.equal(details.extensionsMalformed, false);
  assert.equal(details.transferFeeConfig.hasConfiguredFee, false);
  assert.equal(details.transferFeeConfig.configAuthorityPresent, true);
});

test("malformed TransferFeeConfig lengths and out-of-range basis points fail closed", () => {
  const malformed = mintDetails(mintAccount({ malformedLength: true }));
  assert.equal(malformed.extensionsMalformed, true);

  const invalidRate = mintAccount({ feeBps: 10001 });
  const bytes = Uint8Array.from(atob(invalidRate.value.data[0]), c => c.charCodeAt(0));
  new DataView(bytes.buffer).setUint16(170 + 88, 10001, true);
  invalidRate.value.data[0] = toBase64(bytes);
  assert.equal(mintDetails(invalidRate).extensionsMalformed, true);
});

test("truncated Token-2022 TLV data is not treated as a mint without extensions", () => {
  const bytes = new Uint8Array(166 + 6);
  bytes[44] = 6;
  bytes[45] = 1;
  bytes[165] = 1;
  const view = new DataView(bytes.buffer);
  view.setUint16(166, 1, true);
  view.setUint16(168, 108, true);
  const details = mintDetails({
    value: { owner: TOKEN_2022_PROGRAM, data: [toBase64(bytes), "base64"] }
  });
  assert.equal(details.extensionsMalformed, true);
});


test("parsed Token-2022 JSON without raw TLV bytes fails closed for extension inspection", () => {
  const details = mintDetails({
    value: {
      owner: TOKEN_2022_PROGRAM,
      data: {
        program: "spl-token-2022",
        parsed: {
          type: "mint",
          info: {
            mintAuthority: null,
            freezeAuthority: null,
            decimals: 6,
            extensions: []
          }
        }
      }
    }
  });
  assert.equal(details.extensionsMalformed, true);
  assert.equal(details.transferFeeConfig, null);
});
