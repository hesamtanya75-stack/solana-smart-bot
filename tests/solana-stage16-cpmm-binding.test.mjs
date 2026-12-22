import test from "node:test";
import assert from "node:assert/strict";
import stage16 from "../solana-stage16-route-binding.js";

test("Raydium CPMM pool binding rejects caller-forged route and raw RPC evidence", () => {
  const forged = stage16.evaluateRaydiumCpmmPoolIdentityBinding({
    routeBinding: {
      ok: true,
      signature: "fake",
      transactionSlot: 123,
      boundHops: [{
        protocolVariant: "RaydiumCP",
        poolAddress: "11111111111111111111111111111111",
        poolCpiProgramId: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
        poolCpiAssociationObserved: true,
        poolCpiAccountKeys: []
      }]
    },
    cpmmPdaVaultEvidence: {
      ok: true,
      poolAddress: "11111111111111111111111111111111",
      poolFields: {
        token0Mint: "11111111111111111111111111111111",
        token1Mint: "11111111111111111111111111111111",
        token0Vault: "11111111111111111111111111111111",
        token1Vault: "11111111111111111111111111111111"
      }
    }
  });
  assert.equal(forged.ok, false);
  assert.match(forged.reason, /opaque verified Stage 16 route binding/);
  assert.equal(forged.executionApproval, "BLOCKED");
});

test("Raydium CPMM binding rejects missing evidence and stays fail-closed", () => {
  const result = stage16.evaluateRaydiumCpmmPoolIdentityBinding({});
  assert.equal(result.ok, false);
  assert.equal(result.executionApproval, "BLOCKED");
});
