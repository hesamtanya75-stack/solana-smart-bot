import test from "node:test";
import assert from "node:assert/strict";
import {
  createRoughtimeV1Request,
  deriveRoughtimeV1ChainedNonce,
  verifyRoughtimeV1Response,
  verifyRoughtimeV1TwoRoundSequence
} from "../roughtime-rfc10049-v1.js";

const NOW_SECONDS = 1_800_000_000;

function concat(...parts) {
  const arrays = parts.map(part => new Uint8Array(part));
  const output = new Uint8Array(arrays.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of arrays) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function u32(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
}

function u64(value) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value), true);
  return bytes;
}

function tagNumber(tag) {
  const bytes = new Uint8Array(4);
  for (let i = 0; i < tag.length; i++) bytes[i] = tag.charCodeAt(i);
  return new DataView(bytes.buffer).getUint32(0, true);
}

function encodeMessage(entries) {
  const sorted = entries.map(([tag, value]) => ({ tag, value, number: tagNumber(tag) }))
    .sort((a, b) => a.number - b.number);
  const offsets = [];
  let total = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
    total += sorted[i].value.length;
    offsets.push(u32(total));
  }
  const header = concat(
    u32(sorted.length),
    ...offsets,
    ...sorted.map(entry => u32(entry.number))
  );
  return concat(header, ...sorted.map(entry => entry.value));
}

function packet(message) {
  const magic = new TextEncoder().encode("ROUGHTIM");
  return concat(magic, u32(message.length), message);
}

async function signed(key, context, payload) {
  return new Uint8Array(await crypto.subtle.sign(
    { name: "Ed25519" },
    key,
    concat(new TextEncoder().encode(context + "\0"), payload)
  ));
}

async function makeFixture({ radiusSeconds = 2, midpointSeconds = NOW_SECONDS, mint = NOW_SECONDS - 60, maxt = NOW_SECONDS + 60, rootPair: suppliedRootPair, nonce: suppliedNonce } = {}) {
  const rootPair = suppliedRootPair || await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const onlinePair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const rootPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", rootPair.publicKey));
  const onlinePublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", onlinePair.publicKey));
  const nonce = suppliedNonce || crypto.getRandomValues(new Uint8Array(32));
  const requestPacket = await createRoughtimeV1Request({ nonce, rootPublicKey });
  const leaf = new Uint8Array(await crypto.subtle.digest(
    "SHA-512", concat(new Uint8Array([0]), requestPacket)
  )).slice(0, 32);

  const srep = encodeMessage([
    ["VER", u32(1)],
    ["RADI", u32(radiusSeconds)],
    ["MIDP", u64(midpointSeconds)],
    ["VERS", u32(1)],
    ["ROOT", leaf]
  ]);
  const delegation = encodeMessage([
    ["PUBK", onlinePublicKey],
    ["MINT", u64(mint)],
    ["MAXT", u64(maxt)]
  ]);
  const delegationSignature = await signed(
    rootPair.privateKey, "Roughtime v1 delegation signature", delegation
  );
  const certificate = encodeMessage([
    ["SIG", delegationSignature],
    ["DELE", delegation]
  ]);
  const responseSignature = await signed(
    onlinePair.privateKey, "Roughtime v1 response signature", srep
  );
  const responsePacket = packet(encodeMessage([
    ["SIG", responseSignature],
    ["NONC", nonce],
    ["TYPE", u32(1)],
    ["PATH", new Uint8Array(0)],
    ["SREP", srep],
    ["CERT", certificate],
    ["INDX", u32(0)]
  ]));
  return { rootPublicKey, nonce, expectedNonce: nonce, requestPacket, responsePacket };
}

test("RFC 10049 v1 request builder emits a padded 1024-byte request bound to the root key", async () => {
  const rootPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const rootPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", rootPair.publicKey));
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  const request = await createRoughtimeV1Request({ nonce, rootPublicKey });
  assert.equal(request.byteLength, 1024);
  assert.equal(new TextDecoder().decode(request.slice(0, 8)), "ROUGHTIM");
  assert.equal(new DataView(request.buffer).getUint32(8, true), request.byteLength - 12);
});

test("RFC 10049 v1 verifier validates nonce, root delegation, online signature, and Merkle inclusion", async () => {
  const fixture = await makeFixture();
  const result = await verifyRoughtimeV1Response(fixture);
  assert.deepEqual(result, {
    ok: true,
    version: 1,
    timestampMs: NOW_SECONDS * 1000,
    uncertaintyMs: 2_000,
    lowerBoundMs: (NOW_SECONDS - 2) * 1000,
    upperBoundMs: (NOW_SECONDS + 2) * 1000,
    index: 0
  });
});

test("RFC 10049 v1 verifier rejects nonce substitution, wrong roots, and tampered Merkle index", async () => {
  const fixture = await makeFixture();
  const wrongNonce = await verifyRoughtimeV1Response({
    ...fixture,
    expectedNonce: crypto.getRandomValues(new Uint8Array(32))
  });
  assert.equal(wrongNonce.ok, false);

  const wrongRoot = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const wrongRootPublic = new Uint8Array(await crypto.subtle.exportKey("raw", wrongRoot.publicKey));
  const wrongRootResult = await verifyRoughtimeV1Response({
    ...fixture,
    rootPublicKey: wrongRootPublic
  });
  assert.equal(wrongRootResult.ok, false);

  const oversized = new Uint8Array(fixture.responsePacket.byteLength + 1024);
  oversized.set(fixture.responsePacket);
  new DataView(oversized.buffer).setUint32(8, oversized.byteLength - 12, true);
  const oversizedResult = await verifyRoughtimeV1Response({
    ...fixture,
    responsePacket: oversized
  });
  assert.equal(oversizedResult.ok, false);
  assert.match(oversizedResult.reason, /larger than its request/);

  const tampered = fixture.responsePacket.slice();
  tampered[tampered.length - 1] = 1;
  const tamperedResult = await verifyRoughtimeV1Response({
    ...fixture,
    responsePacket: tampered
  });
  assert.equal(tamperedResult.ok, false);
  assert.match(tamperedResult.reason, /Merkle inclusion proof/);
});

test("RFC 10049 v1 verifier rejects invalid delegation intervals and excessive uncertainty", async () => {
  const invalidDelegation = await makeFixture({ mint: NOW_SECONDS + 10, maxt: NOW_SECONDS - 10 });
  const delegationResult = await verifyRoughtimeV1Response(invalidDelegation);
  assert.equal(delegationResult.ok, false);
  assert.match(delegationResult.reason, /delegated key validity interval/);

  const excessiveRadius = await makeFixture({ radiusSeconds: 11 });
  const radiusResult = await verifyRoughtimeV1Response(excessiveRadius);
  assert.equal(radiusResult.ok, false);
  assert.match(radiusResult.reason, /uncertainty radius/);
});

test("RFC 10049 v1 verifier rejects malformed packet lengths and wrong request root binding", async () => {
  const fixture = await makeFixture();
  const malformed = fixture.responsePacket.slice();
  malformed[8] ^= 1;
  const malformedResult = await verifyRoughtimeV1Response({
    ...fixture,
    responsePacket: malformed
  });
  assert.equal(malformedResult.ok, false);
  assert.match(malformedResult.reason, /message length/);

  const wrongRequestRoot = fixture.requestPacket.slice();
  wrongRequestRoot[wrongRequestRoot.length - 1] ^= 1;
  const requestResult = await verifyRoughtimeV1Response({
    ...fixture,
    requestPacket: wrongRequestRoot
  });
  assert.equal(requestResult.ok, false);
});


test("RFC 10049 v1 verifies the chained six-probe, two-round three-operator measurement", async () => {
  const operatorIds = ["cloudflare-roughtime", "int08h-roughtime", "roughtime-se"];
  const rootPairs = await Promise.all(operatorIds.map(() =>
    crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])
  ));
  const firstNonce = crypto.getRandomValues(new Uint8Array(32));
  const samples = [];
  let nonce = firstNonce;

  for (let i = 0; i < 6; i++) {
    const operatorIndex = i % 3;
    const fixture = await makeFixture({
      rootPair: rootPairs[operatorIndex],
      nonce,
      midpointSeconds: NOW_SECONDS + i
    });
    const randomBytes = i < 5 ? crypto.getRandomValues(new Uint8Array(32)) : undefined;
    samples.push({
      ...fixture,
      operatorId: operatorIds[operatorIndex],
      randomBytes
    });
    if (i < 5) {
      nonce = await deriveRoughtimeV1ChainedNonce({
        previousResponsePacket: fixture.responsePacket,
        randomBytes
      });
    }
  }

  const result = await verifyRoughtimeV1TwoRoundSequence({ firstNonce, samples });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.operatorIds, operatorIds);
  assert.equal(result.samples.length, 6);
});

test("RFC 10049 v1 two-round measurement rejects broken nonce chains and changed operator order", async () => {
  const operatorIds = ["cloudflare-roughtime", "int08h-roughtime", "roughtime-se"];
  const rootPairs = await Promise.all(operatorIds.map(() =>
    crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])
  ));
  const firstNonce = crypto.getRandomValues(new Uint8Array(32));
  const samples = [];
  let nonce = firstNonce;
  for (let i = 0; i < 6; i++) {
    const operatorIndex = i % 3;
    const fixture = await makeFixture({
      rootPair: rootPairs[operatorIndex],
      nonce,
      midpointSeconds: NOW_SECONDS + i
    });
    const randomBytes = i < 5 ? crypto.getRandomValues(new Uint8Array(32)) : undefined;
    samples.push({ ...fixture, operatorId: operatorIds[operatorIndex], randomBytes });
    if (i < 5) nonce = await deriveRoughtimeV1ChainedNonce({
      previousResponsePacket: fixture.responsePacket, randomBytes
    });
  }

  const wrongOrder = samples.map(sample => ({ ...sample }));
  wrongOrder[4].operatorId = "unapproved-operator";
  const orderResult = await verifyRoughtimeV1TwoRoundSequence({ firstNonce, samples: wrongOrder });
  assert.equal(orderResult.ok, false);
  assert.match(orderResult.reason, /same operators, order, and pinned roots/);

  const repeatedRandoms = samples.map(sample => ({ ...sample }));
  repeatedRandoms[1].randomBytes = samples[0].randomBytes;
  const repeatedRandomResult = await verifyRoughtimeV1TwoRoundSequence({
    firstNonce,
    samples: repeatedRandoms
  });
  assert.equal(repeatedRandomResult.ok, false);
  assert.match(repeatedRandomResult.reason, /random values must be unique/);

  const wrongNonce = crypto.getRandomValues(new Uint8Array(32));
  const replacement = await makeFixture({
    rootPair: rootPairs[1],
    nonce: wrongNonce,
    midpointSeconds: NOW_SECONDS + 1
  });
  const brokenChain = samples.map(sample => ({ ...sample }));
  brokenChain[1] = {
    ...replacement,
    operatorId: operatorIds[1],
    randomBytes: samples[1].randomBytes
  };
  const chainResult = await verifyRoughtimeV1TwoRoundSequence({ firstNonce, samples: brokenChain });
  assert.equal(chainResult.ok, false);
  assert.match(chainResult.reason, /sample 2 .*nonce/);
});

test("RFC 10049 v1 two-round measurement rejects different operator labels sharing one root key", async () => {
  const operatorIds = ["operator-alpha", "operator-beta", "operator-gamma"];
  const sharedRoot = await crypto.subtle.generateKey(
    { name: "Ed25519" }, true, ["sign", "verify"]
  );
  const firstNonce = crypto.getRandomValues(new Uint8Array(32));
  const samples = [];
  let nonce = firstNonce;
  for (let i = 0; i < 6; i++) {
    const fixture = await makeFixture({
      rootPair: sharedRoot,
      nonce,
      midpointSeconds: NOW_SECONDS + i
    });
    const randomBytes = i < 5 ? crypto.getRandomValues(new Uint8Array(32)) : undefined;
    samples.push({ ...fixture, operatorId: operatorIds[i % 3], randomBytes });
    if (i < 5) nonce = await deriveRoughtimeV1ChainedNonce({
      previousResponsePacket: fixture.responsePacket,
      randomBytes
    });
  }
  const result = await verifyRoughtimeV1TwoRoundSequence({ firstNonce, samples });
  assert.equal(result.ok, false);
  assert.match(result.reason, /three distinct pinned root public keys/);
});

test("RFC 10049 v1 two-round measurement rejects causal time-order violations", async () => {
  const operatorIds = ["cloudflare-roughtime", "int08h-roughtime", "roughtime-se"];
  const rootPairs = await Promise.all(operatorIds.map(() =>
    crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])
  ));
  const firstNonce = crypto.getRandomValues(new Uint8Array(32));
  const midpoints = [
    NOW_SECONDS, NOW_SECONDS + 1, NOW_SECONDS + 2,
    NOW_SECONDS + 3, NOW_SECONDS - 10, NOW_SECONDS + 5
  ];
  const samples = [];
  let nonce = firstNonce;
  for (let i = 0; i < 6; i++) {
    const operatorIndex = i % 3;
    const fixture = await makeFixture({
      rootPair: rootPairs[operatorIndex],
      nonce,
      midpointSeconds: midpoints[i]
    });
    const randomBytes = i < 5 ? crypto.getRandomValues(new Uint8Array(32)) : undefined;
    samples.push({ ...fixture, operatorId: operatorIds[operatorIndex], randomBytes });
    if (i < 5) nonce = await deriveRoughtimeV1ChainedNonce({
      previousResponsePacket: fixture.responsePacket, randomBytes
    });
  }
  const result = await verifyRoughtimeV1TwoRoundSequence({ firstNonce, samples });
  assert.equal(result.ok, false);
  assert.match(result.reason, /causal time ordering/);
});
