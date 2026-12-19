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
