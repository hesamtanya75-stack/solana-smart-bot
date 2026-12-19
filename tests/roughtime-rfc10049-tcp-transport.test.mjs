import test from "node:test";
import assert from "node:assert/strict";
import {
  exchangeRoughtimeV1Tcp,
  exchangeRoughtimeV1TcpWithRetry,
  queryAndVerifyRoughtimeV1Tcp,
  collectAndVerifyRoughtimeV1TcpTwoRoundSequence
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
async function signRoughtime(key, context, payload) {
  return new Uint8Array(await crypto.subtle.sign(
    { name: "Ed25519" }, key,
    concatBytes(new TextEncoder().encode(context + "\0"), payload)
  ));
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
function dynamicSignedRoughtimeSocket(rootPair, midpointSeconds, writes) {
  let controller;
  const readable = new ReadableStream({ start(value) { controller = value; } });
  const writable = new WritableStream({
    async write(chunk) {
      const requestPacket = new Uint8Array(chunk);
      writes.push(requestPacket);
      const nonce = readRoughtimeField(requestPacket, "NONC");
      const response = await signedRoughtimeResponse({
        rootPair, requestPacket, nonce, midpointSeconds
      });
      controller.enqueue(response);
      controller.close();
    }
  });
  return { readable, writable, close() {} };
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


test("RFC 10049 TCP retry reconnects after a transient failure and succeeds with bounded jitter", async () => {
  const response = packet(new Uint8Array([4, 3, 2, 1]));
  let connects = 0;
  const delays = [];
  const result = await exchangeRoughtimeV1TcpWithRetry({
    hostname: "time.example.net",
    requestPacket: request,
    maxAttempts: 3,
    baseDelayMs: 1_000,
    maxDelayMs: 2_000,
    random: () => 0.5,
    sleep: async ms => { delays.push(ms); },
    connect: async () => {
      connects++;
      if (connects === 1) throw new Error("connection refused");
      return streamSocket([response]).socket;
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
  assert.equal(connects, 2);
  assert.deepEqual(delays, [1_125]);
});

test("RFC 10049 TCP retry does not retry malformed protocol responses", async () => {
  const malformed = packet();
  malformed[0] ^= 1;
  let connects = 0;
  let sleeps = 0;
  const result = await exchangeRoughtimeV1TcpWithRetry({
    hostname: "time.example.net",
    requestPacket: request,
    maxAttempts: 3,
    sleep: async () => { sleeps++; },
    connect: async () => {
      connects++;
      return streamSocket([malformed]).socket;
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.attempts, 1);
  assert.equal(connects, 1);
  assert.equal(sleeps, 0);
});

test("RFC 10049 TCP retry enforces attempt, delay, and jitter bounds", async () => {
  let connects = 0;
  const result = await exchangeRoughtimeV1TcpWithRetry({
    hostname: "time.example.net",
    requestPacket: request,
    maxAttempts: 3,
    baseDelayMs: 1_000,
    maxDelayMs: 2_000,
    random: () => 1,
    sleep: async () => {},
    connect: async () => {
      connects++;
      throw new Error("connection reset");
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /jitter value is invalid/);
  assert.equal(connects, 1);

  const invalid = await exchangeRoughtimeV1TcpWithRetry({
    hostname: "time.example.net",
    requestPacket: request,
    maxAttempts: 4,
    connect: async () => { throw new Error("must not connect"); }
  });
  assert.equal(invalid.ok, false);
  assert.match(invalid.reason, /retry configuration is invalid/);
});


test("RFC 10049 verifier retry options cannot override the pinned TCP endpoint or request", async () => {
  let observed;
  const result = await queryAndVerifyRoughtimeV1Tcp({
    hostname: "pinned.example.net",
    port: 5319,
    rootPublicKey: new Uint8Array(32).fill(7),
    retry: {
      maxAttempts: 1,
      hostname: "attacker.example.net",
      port: 443,
      requestPacket: packet(),
      connect: async () => { throw new Error("must not use retry connector"); },
      maxResponseBytes: 65_507
    },
    connect: async endpoint => {
      observed = endpoint;
      throw new Error("non-retryable connector contract failure");
    }
  });
  assert.equal(result.ok, false);
  assert.deepEqual(observed, { hostname: "pinned.example.net", port: 5319 });
});


test("RFC 10049 TCP transport performs six signed exchanges and verifies each sample before nonce chaining", async () => {
  const operatorIds = ["operator-alpha", "operator-beta", "operator-gamma"];
  const hostnames = ["alpha.example.net", "beta.example.net", "gamma.example.net"];
  const rootPairs = await Promise.all(operatorIds.map(() =>
    crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])
  ));
  const operators = await Promise.all(operatorIds.map(async (operatorId, index) => ({
    operatorId,
    hostname: hostnames[index],
    port: 5319,
    rootPublicKey: new Uint8Array(await crypto.subtle.exportKey(
      "raw", rootPairs[index].publicKey
    ))
  })));
  const firstNonce = crypto.getRandomValues(new Uint8Array(32));
  const sockets = [];
  const writes = [];
  const endpoints = [];
  const result = await collectAndVerifyRoughtimeV1TcpTwoRoundSequence({
    operators,
    firstNonce,
    connect: async endpoint => {
      const operatorIndex = hostnames.indexOf(endpoint.hostname);
      assert.notEqual(operatorIndex, -1);
      endpoints.push(endpoint);
      const socket = dynamicSignedRoughtimeSocket(
        rootPairs[operatorIndex], NOW_SECONDS + endpoints.length, writes
      );
      sockets.push(socket);
      return socket;
    },
    retry: { maxAttempts: 1 }
  });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.operatorIds, operatorIds);
  assert.equal(result.samples.length, 6);
  assert.equal(sockets.length, 6);
  assert.deepEqual(endpoints.map(endpoint => endpoint.hostname),
    [...hostnames, ...hostnames]);
  assert.equal(writes.length, 6);
  for (const requestPacket of writes) {
    assert.equal(requestPacket.byteLength, 1024);
    assert.equal(new TextDecoder().decode(requestPacket.slice(0, 8)), "ROUGHTIM");
    assert.equal(readRoughtimeField(requestPacket, "NONC").byteLength, 32);
  }
});

test("RFC 10049 TCP quorum stops immediately when the first signed response is invalid", async () => {
  const rootPair = await crypto.subtle.generateKey(
    { name: "Ed25519" }, true, ["sign", "verify"]
  );
  const rootPublicKey = new Uint8Array(await crypto.subtle.exportKey(
    "raw", rootPair.publicKey
  ));
  const operators = [
    { operatorId: "operator-alpha", hostname: "alpha.example.net", rootPublicKey },
    { operatorId: "operator-beta", hostname: "beta.example.net", rootPublicKey: new Uint8Array(32).fill(2) },
    { operatorId: "operator-gamma", hostname: "gamma.example.net", rootPublicKey: new Uint8Array(32).fill(3) }
  ];
  const firstNonce = crypto.getRandomValues(new Uint8Array(32));
  const requestPacket = await (await import("../roughtime-rfc10049-v1.js"))
    .createRoughtimeV1Request({ nonce: firstNonce, rootPublicKey });
  const invalidResponse = await signedRoughtimeResponse({
    rootPair, requestPacket, nonce: firstNonce, midpointSeconds: NOW_SECONDS
  });
  invalidResponse[invalidResponse.length - 1] ^= 1;
  let connections = 0;
  const result = await collectAndVerifyRoughtimeV1TcpTwoRoundSequence({
    operators,
    firstNonce,
    connect: async () => {
      connections++;
      return streamSocket([invalidResponse]).socket;
    },
    retry: { maxAttempts: 1 }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /failed verification/);
  assert.equal(connections, 1);
});


test("RFC 10049 TCP reader rejects a single oversized stream chunk before buffering it", async () => {
  const oversized = new Uint8Array(65_508);
  let cancelled = false;
  const socket = {
    readable: new ReadableStream({
      start(controller) { controller.enqueue(oversized); },
      cancel() { cancelled = true; }
    }),
    writable: new WritableStream(),
    close() {}
  };
  const result = await exchangeRoughtimeV1Tcp({
    hostname: "time.example.net",
    requestPacket: request,
    connect: async () => socket
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /chunk exceeds the maximum packet bound/);
  assert.equal(cancelled, true);
});
