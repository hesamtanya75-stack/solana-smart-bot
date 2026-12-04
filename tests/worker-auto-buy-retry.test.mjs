import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const workerSource = await readFile(new URL("../worker.js", import.meta.url), "utf8");
const isolatedImports = new Map([
  ["./rpc-response.mjs", new URL("../rpc-response.mjs", import.meta.url).href],
  ["./holder-concentration.mjs", new URL("../holder-concentration.mjs", import.meta.url).href],
  ["./holder-census.mjs", new URL("../holder-census.mjs", import.meta.url).href],
  ["./token-2022-extensions.mjs", new URL("../token-2022-extensions.mjs", import.meta.url).href],
  ["./spl-mint-account.mjs", new URL("../spl-mint-account.mjs", import.meta.url).href],
  ["./live-trade-coordinator.mjs", new URL("../live-trade-coordinator.mjs", import.meta.url).href],
  ["./auth-guard.mjs", new URL("../auth-guard.mjs", import.meta.url).href],
  ["./paper-trading-state.mjs", new URL("../paper-trading-state.mjs", import.meta.url).href]
]);
let isolatedWorkerSource = workerSource;
for (const [specifier, fileUrl] of isolatedImports) {
  isolatedWorkerSource = isolatedWorkerSource.replaceAll(JSON.stringify(specifier), JSON.stringify(fileUrl));
}
for (const specifier of isolatedImports.keys()) {
  assert.equal(isolatedWorkerSource.includes(JSON.stringify(specifier)), false);
}
const { autoBuy } = await import(
  "data:text/javascript;base64," + Buffer.from(isolatedWorkerSource).toString("base64")
);

test("incomplete holder evidence remains retryable and never creates a paper buy", async () => {
  const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const state = {
    autoEnabled: true,
    paused: false,
    balance: 20,
    trades: [],
    scannedMints: [],
    verifiedScannedMints: [],
    deferredMints: [],
    lastScanReport: []
  };
  const profiles = [{ chainId: "solana", tokenAddress: mint }];
  let clock = 1_000_000;
  let inspections = 0;
  const dependencies = {
    getProfiles: async () => profiles,
    now: () => clock,
    inspect: async () => {
      inspections++;
      if (inspections === 1) {
        return {
          complete: false,
          ok: false,
          reasons: ["Holder census is bounded and incomplete"]
        };
      }
      return {
        complete: true,
        ok: false,
        reasons: ["Complete inspection rejected by risk policy"]
      };
    }
  };

  await autoBuy(state, {}, null, dependencies);

  assert.equal(inspections, 1);
  assert.deepEqual(state.scannedMints, []);
  assert.deepEqual(state.verifiedScannedMints, []);
  assert.deepEqual(state.trades, []);
  assert.equal(state.balance, 20);
  assert.equal(state.deferredMints.length, 1);
  assert.equal(state.deferredMints[0].mint, mint);
  assert.equal(state.deferredMints[0].failureClass, "evidence-unavailable");
  assert.equal(state.lastScanReport[0].status, "deferred");
  const retryAt = state.deferredMints[0].retryAt;
  assert.ok(retryAt > clock);

  // A retry before the backoff expires must not re-run the provider inspection.
  await autoBuy(state, {}, null, dependencies);
  assert.equal(inspections, 1);
  assert.deepEqual(state.scannedMints, []);
  assert.deepEqual(state.trades, []);

  // Once the retry window expires, the same mint is inspected again.
  clock = retryAt + 1;
  await autoBuy(state, {}, null, dependencies);
  assert.equal(inspections, 2);
  assert.deepEqual(state.scannedMints, [mint]);
  assert.deepEqual(state.verifiedScannedMints, [mint]);
  assert.deepEqual(state.deferredMints, []);
  assert.deepEqual(state.trades, []);
  assert.equal(state.balance, 20);
  assert.equal(state.lastScanReport[0].status, "rejected");
});
