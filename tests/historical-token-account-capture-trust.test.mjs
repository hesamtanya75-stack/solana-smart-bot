import test from "node:test";
import assert from "node:assert/strict";
import { loadHistoricalCaptureTrustAnchorsFromWorkerEnv } from "../historical-token-account-capture-trust.mjs";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    encoded = ALPHABET[Number(number % 58n)] + encoded;
    number /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    encoded = "1" + encoded;
  }
  return encoded;
}

function env() {
  return {
    HISTORICAL_CAPTURE_TRUST_CONFIG_VERSION: "1",
    HISTORICAL_CAPTURE_OPERATOR_KEY_ID: "geyser-prod-key-2026-01",
    HISTORICAL_CAPTURE_OPERATOR_PUBLIC_KEY: encodeBase58(new Uint8Array(32).fill(17)),
    HISTORICAL_CAPTURE_STREAM_ID: "geyser-stream-a",
    HISTORICAL_CAPTURE_ROOT_ANCHOR_ID: "solana-finalized-bootstrap-2026-12-01",
    HISTORICAL_CAPTURE_ROOT_ANCHOR_SLOT: "400000000",
    HISTORICAL_CAPTURE_ROOT_ANCHOR_BLOCKHASH: encodeBase58(new Uint8Array(32).fill(23)),
    HISTORICAL_CAPTURE_CLUSTER_GENESIS_HASH: encodeBase58(new Uint8Array(32).fill(29)),
    HISTORICAL_CAPTURE_PROVIDER_ID: "geyser-provider-a",
    HISTORICAL_CAPTURE_STREAM_EPOCH: "epoch-a",
    HISTORICAL_CAPTURE_ALLOWED_EVENT_KINDS: "transaction.notification,account.update"
  };
}

test("loads immutable operator pin and root anchor from Worker environment only", () => {
  const result = loadHistoricalCaptureTrustAnchorsFromWorkerEnv(env());
  assert.equal(result.configured, true);
  assert.equal(result.verified, false);
  assert.equal(result.operatorKeyId, "geyser-prod-key-2026-01");
  assert.equal(result.expectedStreamId, "geyser-stream-a");
  assert.equal(result.rootAnchor.slot, 400000000);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.rootAnchor), true);
  assert.equal("privateKey" in result, false);
  assert.equal("expectedNextSequence" in result, false);
});

test("fails closed when any trusted binding is absent", () => {
  const bindings = env();
  delete bindings.HISTORICAL_CAPTURE_OPERATOR_PUBLIC_KEY;
  const result = loadHistoricalCaptureTrustAnchorsFromWorkerEnv(bindings);
  assert.equal(result.configured, false);
  assert.equal(result.status, "unconfigured");
  assert.equal(result.reason, "trusted-anchor-bindings-missing");
});

test("rejects unsupported config versions, malformed identifiers, and noncanonical slots", () => {
  for (const [key, value] of [
    ["HISTORICAL_CAPTURE_TRUST_CONFIG_VERSION", "2"],
    ["HISTORICAL_CAPTURE_OPERATOR_KEY_ID", "bad key id"],
    ["HISTORICAL_CAPTURE_STREAM_ID", "bad stream id"],
    ["HISTORICAL_CAPTURE_ROOT_ANCHOR_SLOT", "0400000000"]
  ]) {
    const bindings = env();
    bindings[key] = value;
    assert.equal(loadHistoricalCaptureTrustAnchorsFromWorkerEnv(bindings).configured, false, key);
  }
});

test("rejects malformed or noncanonical base58 public keys and root hashes", () => {
  const badKey = env();
  badKey.HISTORICAL_CAPTURE_OPERATOR_PUBLIC_KEY = "0".repeat(32);
  assert.equal(loadHistoricalCaptureTrustAnchorsFromWorkerEnv(badKey).reason,
    "trusted-anchor-encoding-invalid");

  const badRoot = env();
  badRoot.HISTORICAL_CAPTURE_ROOT_ANCHOR_BLOCKHASH = "1".repeat(31);
  assert.equal(loadHistoricalCaptureTrustAnchorsFromWorkerEnv(badRoot).reason,
    "trusted-anchor-encoding-invalid");
});

test("rejects oversized base58 trust-anchor bindings before BigInt decoding", () => {
  const oversizedKey = env();
  oversizedKey.HISTORICAL_CAPTURE_OPERATOR_PUBLIC_KEY = "1".repeat(100_000);
  assert.equal(loadHistoricalCaptureTrustAnchorsFromWorkerEnv(oversizedKey).reason,
    "trusted-anchor-encoding-invalid");

  const oversizedRoot = env();
  oversizedRoot.HISTORICAL_CAPTURE_ROOT_ANCHOR_BLOCKHASH = "1".repeat(100_000);
  assert.equal(loadHistoricalCaptureTrustAnchorsFromWorkerEnv(oversizedRoot).reason,
    "trusted-anchor-encoding-invalid");
});

test("rejects unsafe integer root slots", () => {
  const bindings = env();
  bindings.HISTORICAL_CAPTURE_ROOT_ANCHOR_SLOT = "9007199254740992";
  assert.equal(loadHistoricalCaptureTrustAnchorsFromWorkerEnv(bindings).configured, false);
});


test("does not execute accessor-backed Worker trust bindings", () => {
  const bindings = env();
  let getterCalls = 0;
  delete bindings.HISTORICAL_CAPTURE_OPERATOR_PUBLIC_KEY;
  Object.defineProperty(bindings, "HISTORICAL_CAPTURE_OPERATOR_PUBLIC_KEY", {
    enumerable: true,
    configurable: true,
    get() {
      getterCalls++;
      return env().HISTORICAL_CAPTURE_OPERATOR_PUBLIC_KEY;
    }
  });
  const result = loadHistoricalCaptureTrustAnchorsFromWorkerEnv(bindings);
  assert.equal(getterCalls, 0);
  assert.equal(result.configured, false);
  assert.equal(result.reason, "trusted-anchor-bindings-missing");
});

test("rejects throwing Proxy reflection traps without escaping", () => {
  const hostile = new Proxy(env(), {
    ownKeys() { throw new Error("hostile environment reflection"); }
  });
  const result = loadHistoricalCaptureTrustAnchorsFromWorkerEnv(hostile);
  assert.equal(result.configured, false);
  assert.equal(result.reason, "worker-environment-inspection-failed");
});
