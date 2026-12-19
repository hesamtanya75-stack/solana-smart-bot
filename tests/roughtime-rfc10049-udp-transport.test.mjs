import test from "node:test";
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import {
  exchangeRoughtimeV1Udp,
  queryAndVerifyRoughtimeV1Udp,
  collectAndVerifyRoughtimeV1UdpTwoRoundSequence
} from "../roughtime-rfc10049-udp-transport.js";

const MAGIC = new TextEncoder().encode("ROUGHTIM");
function packet(message = new Uint8Array([1, 2, 3, 4])) {
  const out = new Uint8Array(12 + message.length);
  out.set(MAGIC);
  new DataView(out.buffer).setUint32(8, message.length, true);
  out.set(message, 12);
  return out;
}
const request = packet(new Uint8Array(64));

function listen(handler) {
  const socket = createSocket("udp4");
  return new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.bind(0, "127.0.0.1", () => {
      socket.off("error", reject);
      const address = socket.address();
      socket.on("message", (message, remote) => handler(socket, message, remote));
      resolve({ socket, port: address.port });
    });
  });
}

test("RFC 10049 UDP exchange sends one datagram and returns one complete response", async () => {
  const response = packet(new Uint8Array([9, 8, 7, 6]));
  const server = await listen((socket, message, remote) => {
    assert.deepEqual(new Uint8Array(message), request);
    socket.send(response, remote.port, remote.address);
  });
  try {
    const result = await exchangeRoughtimeV1Udp({
      hostname: "127.0.0.1",
      port: server.port,
      requestPacket: request
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.responsePacket, response);
  } finally {
    server.socket.close();
  }
});

test("RFC 10049 UDP exchange rejects invalid endpoint, packet framing, and oversized responses", async () => {
  const invalidEndpoint = await exchangeRoughtimeV1Udp({
    hostname: "https://example.net",
    requestPacket: request
  });
  assert.equal(invalidEndpoint.ok, false);

  const badRequest = request.slice();
  badRequest[0] ^= 0xff;
  const invalidPacket = await exchangeRoughtimeV1Udp({
    hostname: "127.0.0.1",
    requestPacket: badRequest
  });
  assert.equal(invalidPacket.ok, false);
  assert.match(invalidPacket.reason, /magic/);

  const oversized = packet(new Uint8Array(request.length));
  new DataView(oversized.buffer).setUint32(8, request.length, true);
  const server = await listen((socket, _message, remote) => {
    socket.send(oversized, remote.port, remote.address);
  });
  try {
    const result = await exchangeRoughtimeV1Udp({
      hostname: "127.0.0.1",
      port: server.port,
      requestPacket: request
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /exceeds request size/);
  } finally {
    server.socket.close();
  }
});

test("RFC 10049 UDP exchange times out without treating silence as a sample", async () => {
  const server = await listen(() => {});
  try {
    const result = await exchangeRoughtimeV1Udp({
      hostname: "127.0.0.1",
      port: server.port,
      requestPacket: request,
      timeoutMs: 100
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /timed out/);
  } finally {
    server.socket.close();
  }
});

test("RFC 10049 UDP verifier rejects invalid pinned keys and retry bounds before network access", async () => {
  const invalidKey = await queryAndVerifyRoughtimeV1Udp({
    hostname: "127.0.0.1",
    rootPublicKey: new Uint8Array(31)
  });
  assert.equal(invalidKey.ok, false);
  assert.match(invalidKey.reason, /configuration is invalid/);

  const invalidRetry = await queryAndVerifyRoughtimeV1Udp({
    hostname: "127.0.0.1",
    rootPublicKey: new Uint8Array(32).fill(1),
    maxAttempts: 4
  });
  assert.equal(invalidRetry.ok, false);
  assert.match(invalidRetry.reason, /configuration is invalid/);
});


test("RFC 10049 UDP two-round quorum rejects duplicate operators and roots before network access", async () => {
  const rootA = new Uint8Array(32).fill(1);
  const rootB = new Uint8Array(32).fill(2);
  const duplicateIdentity = await collectAndVerifyRoughtimeV1UdpTwoRoundSequence({
    operators: [
      { operatorId: "operator-alpha", hostname: "127.0.0.1", port: 5319, rootPublicKey: rootA },
      { operatorId: "operator-alpha", hostname: "127.0.0.1", port: 2002, rootPublicKey: rootB },
      { operatorId: "operator-gamma", hostname: "127.0.0.1", port: 5319, rootPublicKey: new Uint8Array(32).fill(3) }
    ]
  });
  assert.equal(duplicateIdentity.ok, false);
  assert.match(duplicateIdentity.reason, /three distinct configured operators/);

  const duplicateRoot = await collectAndVerifyRoughtimeV1UdpTwoRoundSequence({
    operators: [
      { operatorId: "operator-alpha", hostname: "127.0.0.1", rootPublicKey: rootA },
      { operatorId: "operator-beta", hostname: "127.0.0.1", rootPublicKey: rootB },
      { operatorId: "operator-gamma", hostname: "127.0.0.1", rootPublicKey: rootA }
    ]
  });
  assert.equal(duplicateRoot.ok, false);
  assert.match(duplicateRoot.reason, /three distinct configured operators/);
});

test("RFC 10049 UDP two-round quorum rejects invalid configuration without network access", async () => {
  const result = await collectAndVerifyRoughtimeV1UdpTwoRoundSequence({
    operators: [],
    firstNonce: new Uint8Array(31)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /quorum configuration is invalid/);
});


const NOW_SECONDS = 1_800_000_000;
function concatBytes(...parts) {
  const arrays = parts.map(part => new Uint8Array(part));
  const out = new Uint8Array(arrays.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of arrays) { out.set(part, offset); offset += part.length; }
  return out;
}
function u32(value) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}
function u64(value) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(value), true);
  return out;
}
function encodeRoughtimeMessage(entries) {
  const number = tag => {
    const raw = new Uint8Array(4);
    for (let i = 0; i < tag.length; i++) raw[i] = tag.charCodeAt(i);
    return new DataView(raw.buffer).getUint32(0, true);
  };
  const sorted = entries.map(([tag, value]) => ({ tag, value, id: number(tag) }))
    .sort((a, b) => a.id - b.id);
  const offsets = [];
  let size = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
    size += sorted[i].value.length;
    offsets.push(u32(size));
  }
  return concatBytes(u32(sorted.length), ...offsets,
    ...sorted.map(item => u32(item.id)), ...sorted.map(item => item.value));
}
function roughtimePacket(message) {
  return concatBytes(MAGIC, u32(message.length), message);
}
function readRoughtimeField(packetBytes, wantedTag) {
  const message = packetBytes.subarray(12);
  const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
  const count = view.getUint32(0, true);
  const headerBytes = 8 * count;
  const valuesLength = message.byteLength - headerBytes;
  const raw = new Uint8Array(4);
  for (let i = 0; i < wantedTag.length; i++) raw[i] = wantedTag.charCodeAt(i);
  const wanted = new DataView(raw.buffer).getUint32(0, true);
  const tagStart = 4 + 4 * (count - 1);
  for (let i = 0; i < count; i++) {
    if (view.getUint32(tagStart + 4 * i, true) !== wanted) continue;
    const start = i === 0 ? 0 : view.getUint32(4 + 4 * (i - 1), true);
    const end = i + 1 < count ? view.getUint32(4 + 4 * i, true) : valuesLength;
    return message.slice(headerBytes + start, headerBytes + end);
  }
  throw new Error("Roughtime request field is missing: " + wantedTag);
}
async function signRoughtime(key, context, payload) {
  return new Uint8Array(await crypto.subtle.sign(
    { name: "Ed25519" }, key,
    concatBytes(new TextEncoder().encode(context + "\0"), payload)
  ));
}
async function signedRoughtimeResponse({ rootPair, requestPacket, nonce, midpointSeconds }) {
  const onlinePair = await crypto.subtle.generateKey(
    { name: "Ed25519" }, true, ["sign", "verify"]
  );
  const onlinePublicKey = new Uint8Array(
    await crypto.subtle.exportKey("raw", onlinePair.publicKey)
  );
  const leaf = new Uint8Array(await crypto.subtle.digest(
    "SHA-512", concatBytes(new Uint8Array([0]), requestPacket)
  )).slice(0, 32);
  const srep = encodeRoughtimeMessage([
    ["VER", u32(1)], ["RADI", u32(2)], ["MIDP", u64(midpointSeconds)],
    ["VERS", u32(1)], ["ROOT", leaf]
  ]);
  const delegation = encodeRoughtimeMessage([
    ["PUBK", onlinePublicKey], ["MINT", u64(NOW_SECONDS - 100)],
    ["MAXT", u64(NOW_SECONDS + 100)]
  ]);
  const delegationSignature = await signRoughtime(
    rootPair.privateKey, "Roughtime v1 delegation signature", delegation
  );
  const certificate = encodeRoughtimeMessage([
    ["SIG", delegationSignature], ["DELE", delegation]
  ]);
  const responseSignature = await signRoughtime(
    onlinePair.privateKey, "Roughtime v1 response signature", srep
  );
  return roughtimePacket(encodeRoughtimeMessage([
    ["SIG", responseSignature], ["NONC", nonce], ["TYPE", u32(1)],
    ["PATH", new Uint8Array(0)], ["SREP", srep], ["CERT", certificate],
    ["INDX", u32(0)]
  ]));
}

test("RFC 10049 UDP quorum verifies six signed samples across two chained rounds", async () => {
  const operatorIds = ["operator-alpha", "operator-beta", "operator-gamma"];
  const rootPairs = await Promise.all(operatorIds.map(() =>
    crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])
  ));
  const servers = [];
  const operators = [];
  const counts = [0, 0, 0];
  for (let i = 0; i < operatorIds.length; i++) {
    const rootPair = rootPairs[i];
    const server = await listen(async (socket, message, remote) => {
      try {
        const requestPacket = new Uint8Array(message);
        const nonce = readRoughtimeField(requestPacket, "NONC");
        const response = await signedRoughtimeResponse({
          rootPair,
          requestPacket,
          nonce,
          midpointSeconds: NOW_SECONDS + counts[i] + 1
        });
        counts[i]++;
        socket.send(response, remote.port, remote.address);
      } catch (error) {
        assert.fail(String(error?.message || error));
      }
    });
    servers.push(server);
    operators.push({
      operatorId: operatorIds[i],
      hostname: "127.0.0.1",
      port: server.port,
      rootPublicKey: new Uint8Array(await crypto.subtle.exportKey(
        "raw", rootPair.publicKey
      ))
    });
  }
  let randomCounter = 0;
  try {
    const result = await collectAndVerifyRoughtimeV1UdpTwoRoundSequence({
      operators,
      firstNonce: new Uint8Array(32).fill(9),
      timeoutMs: 2_000,
      randomBytes: () => new Uint8Array(32).fill(++randomCounter)
    });
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.transport, "udp");
    assert.deepEqual(result.operatorIds, operatorIds);
    assert.equal(result.samples.length, 6);
    assert.deepEqual(counts, [2, 2, 2]);
  } finally {
    for (const server of servers) server.socket.close();
  }
});
