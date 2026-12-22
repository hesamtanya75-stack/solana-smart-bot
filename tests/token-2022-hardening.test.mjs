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

test("fails closed on every Token-2022 extension outside the narrow allowlist", () => {
  const allowed = { mint: [1, 18, 19], account: [2, 7] };
  for (const [kind, accountType] of [["mint", 1], ["account", 2]]) {
    for (let type = 1; type <= 40; type++) {
      if (allowed[kind].includes(type)) continue;
      const decoded = token2022.decodeToken2022Account({
        owner: OWNER, kind, data: accountData(accountType, tlv(type, new Uint8Array(8)))
      });
      assert.equal(decoded.supported, false, `${kind} extension ${type}`);
    }
  }
});

test("rejects multisig-sized 355-byte data as a mint or token account", () => {
  for (const [kind, accountType] of [["mint", 1], ["account", 2]]) {
    const data = new Uint8Array(355);
    data[165] = accountType;
    const decoded = token2022.decodeToken2022Account({ owner: OWNER, kind, data });
    assert.equal(decoded.ok, false);
    assert.match(decoded.reason, /multisig-sized/);
  }
});
