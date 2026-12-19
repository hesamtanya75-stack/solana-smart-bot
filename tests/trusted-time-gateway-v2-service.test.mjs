import test from "node:test";
import assert from "node:assert/strict";
import { createTrustedTimeV2GatewayServiceWithCollector } from "../trusted-time-gateway-v2-service-core.js";
import { createTrustedTimeV2GatewayService } from "../trusted-time-gateway-v2-service.js";
import { verifyTrustedTimeV2AttestationProof } from "../trusted-time-attestation-v2.js";

const NOW = 1_800_000_000_000;
const NONCE = "a".repeat(64);
const IDS = ["cloudflare-roughtime", "int08h-roughtime", "roughtime-se"];

function toBase64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

async function fixture(overrides = {}) {
  const gatewayKeys = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const operators = IDS.map((operatorId, index) => ({
    operatorId,
    hostname: `time-${index}.example.test`,
    port: 5319,
    rootPublicKey: new Uint8Array(32).fill(index + 1),
    independence: {
      legalEntityId: `legal-entity-${index}`,
      operationalControlId: `ops-control-${index}`,
      hostingControlId: `hosting-control-${index}`,
      upstreamTimeSourceIds: [`upstream-time-${index}`]
    }
  }));
  const samples = IDS.flatMap((operatorId, index) => [
    { operatorId, lowerBoundMs: NOW - 1000 + index * 100, upperBoundMs: NOW + 1000 + index * 100 },
    { operatorId, lowerBoundMs: NOW - 500 + index * 100, upperBoundMs: NOW + 1500 + index * 100 }
  ]);
  const collectSequence = async ({ firstNonce }) => {
    assert.equal(firstNonce.byteLength, 32);
    return { ok: true, operatorIds: IDS, samples };
  };
  const service = createTrustedTimeV2GatewayServiceWithCollector({
    operators, connect: async () => { throw new Error("not used by injected collector"); },
    gatewayKeyId: "gateway-test-key", gatewayPrivateKey: gatewayKeys.privateKey,
    collectSequence, ...overrides
  });
  return { service, gatewayKeys, operators, samples };
}

test("gateway service signs a nonce-bound V2 attestation from three operators and six verified rounds", async () => {
  const f = await fixture();
  const issued = await f.service.issue({ nonce: NONCE });
  assert.equal(issued.ok, true);
  assert.equal(issued.evidence.verifiedRoundCount, 6);
  assert.deepEqual(issued.attestation.sourceOperatorIds, [...IDS].sort());
  const verified = await verifyTrustedTimeV2AttestationProof({
    ...issued.attestation,
    expectedKeyId: "gateway-test-key",
    pinnedPublicKeyBase64: toBase64(await crypto.subtle.exportKey("raw", f.gatewayKeys.publicKey))
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.nonce, NONCE);
});

test("gateway service rejects malformed request nonce before contacting operators", async () => {
  const f = await fixture();
  const result = await f.service.issue({ nonce: "not-a-nonce" });
  assert.equal(result.ok, false);
  assert.match(result.reason, /nonce/);
});

test("gateway service rejects missing or failed six-packet verification", async () => {
  const f = await fixture({ collectSequence: async () => ({ ok: false, reason: "bad signature" }) });
  const result = await f.service.issue({ nonce: NONCE });
  assert.equal(result.ok, false);
  assert.match(result.reason, /collection failed/);
});

test("gateway service rejects disjoint rounds for one operator", async () => {
  const f = await fixture();
  const broken = f.samples.map(sample => ({ ...sample }));
  broken[1] = { ...broken[1], lowerBoundMs: NOW + 50_000, upperBoundMs: NOW + 51_000 };
  const service = createTrustedTimeV2GatewayServiceWithCollector({
    operators: f.operators, connect: async () => {},
    gatewayKeyId: "gateway-test-key", gatewayPrivateKey: f.gatewayKeys.privateKey,
    collectSequence: async () => ({ ok: true, operatorIds: IDS, samples: broken })
  });
  const result = await service.issue({ nonce: NONCE });
  assert.equal(result.ok, false);
  assert.match(result.reason, /round intervals/);
});

test("gateway service rejects duplicate endpoints and duplicate root keys", async () => {
  const f = await fixture();
  const duplicateEndpoint = f.operators.map(item => ({ ...item }));
  duplicateEndpoint[2].hostname = duplicateEndpoint[1].hostname;
  assert.throws(() => createTrustedTimeV2GatewayServiceWithCollector({
    operators: duplicateEndpoint, connect: async () => {},
    gatewayKeyId: "gateway-test-key", gatewayPrivateKey: f.gatewayKeys.privateKey
  }), /configuration/);
  const duplicateRoot = f.operators.map(item => ({ ...item, rootPublicKey: new Uint8Array(item.rootPublicKey) }));
  duplicateRoot[2].rootPublicKey = duplicateRoot[1].rootPublicKey;
  assert.throws(() => createTrustedTimeV2GatewayServiceWithCollector({
    operators: duplicateRoot, connect: async () => {},
    gatewayKeyId: "gateway-test-key", gatewayPrivateKey: f.gatewayKeys.privateKey
  }), /configuration/);
});

test("gateway service snapshots operator endpoints and pinned root keys at construction", async () => {
  const gatewayKeys = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const operators = IDS.map((operatorId, index) => ({
    operatorId, hostname: `pinned-${index}.example.test`, port: 5319,
    rootPublicKey: new Uint8Array(32).fill(index + 10),
    independence: {
      legalEntityId: `legal-entity-${index}`,
      operationalControlId: `ops-control-${index}`,
      hostingControlId: `hosting-control-${index}`,
      upstreamTimeSourceIds: [`upstream-time-${index}`]
    }
  }));
  const originalRoot = new Uint8Array(operators[0].rootPublicKey);
  let observed;
  const collectSequence = async ({ operators: received, firstNonce }) => {
    observed = received;
    assert.equal(firstNonce.byteLength, 32);
    return { ok: true, operatorIds: IDS, samples: IDS.flatMap((operatorId, index) => [
      { operatorId, lowerBoundMs: NOW - 500, upperBoundMs: NOW + 500 },
      { operatorId, lowerBoundMs: NOW - 400, upperBoundMs: NOW + 400 }
    ]) };
  };
  const service = createTrustedTimeV2GatewayServiceWithCollector({
    operators, connect: async () => {}, gatewayKeyId: "gateway-test-key",
    gatewayPrivateKey: gatewayKeys.privateKey, collectSequence
  });
  operators[0].hostname = "attacker.example.test";
  operators[0].rootPublicKey.fill(255);
  const result = await service.issue({ nonce: NONCE });
  assert.equal(result.ok, true);
  assert.equal(observed[0].hostname, "pinned-0.example.test");
  assert.deepEqual(observed[0].rootPublicKey, originalRoot);
});


test("gateway service rejects shared legal entity, operational control, hosting control, or upstream time source", async () => {
  const f = await fixture();
  const cases = [
    operators => { operators[2].independence.legalEntityId = operators[1].independence.legalEntityId; },
    operators => { operators[2].independence.operationalControlId = operators[1].independence.operationalControlId; },
    operators => { operators[2].independence.hostingControlId = operators[1].independence.hostingControlId; },
    operators => { operators[2].independence.upstreamTimeSourceIds = [...operators[1].independence.upstreamTimeSourceIds]; }
  ];
  for (const mutate of cases) {
    const operators = f.operators.map(item => ({
      ...item,
      rootPublicKey: new Uint8Array(item.rootPublicKey),
      independence: {
        ...item.independence,
        upstreamTimeSourceIds: [...item.independence.upstreamTimeSourceIds]
      }
    }));
    mutate(operators);
    assert.throws(() => createTrustedTimeV2GatewayServiceWithCollector({
      operators, connect: async () => {},
      gatewayKeyId: "gateway-test-key", gatewayPrivateKey: f.gatewayKeys.privateKey
    }), /configuration/);
  }
});

test("gateway service snapshots operator independence metadata at construction", async () => {
  const f = await fixture();
  const observed = [];
  const service = createTrustedTimeV2GatewayServiceWithCollector({
    operators: f.operators,
    connect: async () => {},
    gatewayKeyId: "gateway-test-key",
    gatewayPrivateKey: f.gatewayKeys.privateKey,
    collectSequence: async ({ operators, firstNonce }) => {
      assert.equal(firstNonce.byteLength, 32);
      observed.push(operators);
      return { ok: true, operatorIds: IDS, samples: f.samples };
    }
  });
  f.operators[0].independence.legalEntityId = "attacker-entity";
  f.operators[0].independence.upstreamTimeSourceIds[0] = "attacker-upstream";
  const result = await service.issue({ nonce: NONCE });
  assert.equal(result.ok, true);
  assert.equal(observed[0][0].independence.legalEntityId, "legal-entity-0");
  assert.deepEqual(observed[0][0].independence.upstreamTimeSourceIds, ["upstream-time-0"]);
  assert.equal(Object.isFrozen(observed[0][0].independence), true);
});


test("production gateway entry point ignores caller-supplied collector injection", async () => {
  const gatewayKeys = await crypto.subtle.generateKey(
    { name: "Ed25519" }, true, ["sign", "verify"]
  );
  const operators = IDS.map((operatorId, index) => ({
    operatorId,
    hostname: `time-${index}.example.test`,
    port: 5319,
    rootPublicKey: new Uint8Array(32).fill(index + 1),
    independence: {
      legalEntityId: `legal-entity-${index}`,
      operationalControlId: `ops-control-${index}`,
      hostingControlId: `hosting-control-${index}`,
      upstreamTimeSourceIds: [`upstream-time-${index}`]
    }
  }));
  const service = createTrustedTimeV2GatewayService({
    operators,
    connect: async () => { throw new Error("synthetic transport unavailable"); },
    gatewayKeyId: "gateway-test-key",
    gatewayPrivateKey: gatewayKeys.privateKey,
    // This untrusted override must not reach the production orchestration.
    collectSequence: async () => ({
      ok: true,
      operatorIds: IDS,
      samples: IDS.flatMap(operatorId => [
        { operatorId, lowerBoundMs: NOW - 1000, upperBoundMs: NOW + 1000 },
        { operatorId, lowerBoundMs: NOW - 1000, upperBoundMs: NOW + 1000 }
      ])
    })
  });
  const result = await service.issue({ nonce: NONCE });
  assert.equal(result.ok, false);
  assert.match(result.reason, /collection failed/);
});


test("gateway service computes exact trusted-time midpoint near the safe-integer limit", async () => {
  const f = await fixture();
  const lower = Number.MAX_SAFE_INTEGER - 1000;
  const upper = Number.MAX_SAFE_INTEGER - 1;
  const edgeSamples = IDS.flatMap(operatorId => [
    { operatorId, lowerBoundMs: lower, upperBoundMs: upper },
    { operatorId, lowerBoundMs: lower, upperBoundMs: upper }
  ]);
  const service = createTrustedTimeV2GatewayServiceWithCollector({
    operators: f.operators,
    connect: async () => {},
    gatewayKeyId: "gateway-test-key",
    gatewayPrivateKey: f.gatewayKeys.privateKey,
    collectSequence: async () => ({ ok: true, operatorIds: IDS, samples: edgeSamples })
  });
  const result = await service.issue({ nonce: NONCE });
  assert.equal(result.ok, true);
  assert.equal(result.attestation.timestampMs, lower + Math.floor((upper - lower) / 2));
  assert.equal(result.attestation.uncertaintyMs, Math.ceil((upper - lower) / 2));
  assert.equal(Number.isSafeInteger(
    result.attestation.timestampMs + result.attestation.uncertaintyMs
  ), true);
});
