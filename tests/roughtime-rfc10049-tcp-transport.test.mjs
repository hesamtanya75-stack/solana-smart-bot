import test from "node:test";
import assert from "node:assert/strict";
import {
  exchangeRoughtimeV1Tcp
} from "../roughtime-rfc10049-tcp-transport.js";

const MAGIC = new TextEncoder().encode("ROUGHTIM");
function packet(message = new Uint8Array([1, 2, 3, 4])) {
  const out = new Uint8Array(12 + message.length);
  out.set(MAGIC);
  new DataView(out.buffer).setUint32(8, message.length, true);
  out.set(message, 12);
  return out;
}
function streamSocket(responseChunks) {
  let writes = [];
  let index = 0;
  let cancelled = false;
  const readable = new ReadableStream({
    pull(controller) {
      if (index < responseChunks.length) controller.enqueue(responseChunks[index++]);
      else controller.close();
    },
    cancel() { cancelled = true; }
  });
  const writable = new WritableStream({
    write(chunk) { writes.push(new Uint8Array(chunk)); }
  });
  return {
    socket: { readable, writable, close() {} },
    writes,
    wasCancelled: () => cancelled
  };
}
const request = packet(new Uint8Array(64));

test("RFC 10049 TCP exchange frames a response split across arbitrary stream chunks", async () => {
  const response = packet(new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2]));
  const fake = streamSocket([
    response.slice(0, 3),
    response.slice(3, 11),
    response.slice(11, 14),
    response.slice(14)
  ]);
  const result = await exchangeRoughtimeV1Tcp({
    hostname: "time.example.net",
    port: 5319,
    requestPacket: request,
    connect: async () => fake.socket
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.responsePacket, response);
  assert.equal(fake.writes.length, 1);
  assert.deepEqual(fake.writes[0], request);
});

test("RFC 10049 TCP exchange rejects malformed magic and oversized response framing", async () => {
  const badMagic = packet();
  badMagic[0] ^= 0xff;
  const bad = streamSocket([badMagic]);
  const badResult = await exchangeRoughtimeV1Tcp({
    hostname: "time.example.net", requestPacket: request,
    connect: async () => bad.socket
  });
  assert.equal(badResult.ok, false);
  assert.match(badResult.reason, /magic/);

  const tooLarge = packet(new Uint8Array(request.length));
  new DataView(tooLarge.buffer).setUint32(8, request.length, true);
  const large = streamSocket([tooLarge]);
  const largeResult = await exchangeRoughtimeV1Tcp({
    hostname: "time.example.net", requestPacket: request,
    connect: async () => large.socket
  });
  assert.equal(largeResult.ok, false);
  assert.match(largeResult.reason, /length|bound/);
});

test("RFC 10049 TCP exchange rejects invalid endpoint, early EOF, and connector failures", async () => {
  const invalid = await exchangeRoughtimeV1Tcp({
    hostname: "https://time.example.net", requestPacket: request,
    connect: async () => { throw new Error("must not connect"); }
  });
  assert.equal(invalid.ok, false);

  const short = streamSocket([packet().slice(0, 8)]);
  const shortResult = await exchangeRoughtimeV1Tcp({
    hostname: "time.example.net", requestPacket: request,
    connect: async () => short.socket
  });
  assert.equal(shortResult.ok, false);
  assert.match(shortResult.reason, /ended before/);

  const failed = await exchangeRoughtimeV1Tcp({
    hostname: "time.example.net", requestPacket: request,
    connect: async () => { throw new Error("connection refused"); }
  });
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /connection refused/);
});

test("RFC 10049 TCP exchange rejects response larger than original request", async () => {
  const response = packet(new Uint8Array(request.length));
  new DataView(response.buffer).setUint32(8, request.length, true);
  const fake = streamSocket([response]);
  const result = await exchangeRoughtimeV1Tcp({
    hostname: "time.example.net", requestPacket: request,
    connect: async () => fake.socket
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /request-size bound/);
});


test("RFC 10049 TCP quorum refuses duplicate operator identities or pinned roots before connecting", async () => {
  const rootA = new Uint8Array(32).fill(1);
  const rootB = new Uint8Array(32).fill(2);
  let connectCalls = 0;
  const { collectAndVerifyRoughtimeV1TcpTwoRoundSequence } =
    await import("../roughtime-rfc10049-tcp-transport.js");
  const operators = [
    { operatorId: "operator-alpha", hostname: "a.example.net", rootPublicKey: rootA },
    { operatorId: "operator-beta", hostname: "b.example.net", rootPublicKey: rootB },
    { operatorId: "operator-gamma", hostname: "c.example.net", rootPublicKey: rootA }
  ];
  const result = await collectAndVerifyRoughtimeV1TcpTwoRoundSequence({
    operators,
    connect: async () => { connectCalls++; throw new Error("must not connect"); }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /three distinct configured operators and pinned root keys/);
  assert.equal(connectCalls, 0);
});


test("RFC 10049 TCP exchange closes a socket that connects after its timeout", async () => {
  let resolveConnect;
  let closeCalls = 0;
  const delayedSocket = {
    readable: new ReadableStream({ start() {} }),
    writable: new WritableStream(),
    close() { closeCalls++; }
  };
  const pending = new Promise(resolve => { resolveConnect = resolve; });
  const resultPromise = exchangeRoughtimeV1Tcp({
    hostname: "time.example.net",
    requestPacket: request,
    timeoutMs: 100,
    connect: () => pending
  });
  const result = await resultPromise;
  assert.equal(result.ok, false);
  assert.match(result.reason, /timed out/);
  resolveConnect(delayedSocket);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(closeCalls, 1);
});
