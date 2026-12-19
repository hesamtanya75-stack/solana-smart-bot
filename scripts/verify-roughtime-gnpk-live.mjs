// One-shot live qualification probe for the documented GNPK RFC 10049 v1
// candidate. It tests only the three transport/port combinations configured
// for this v1 packet protocol. Port 2002/TCP is intentionally excluded:
// published evidence does not establish RFC 10049 v1 support on that listener,
// and a different Flex/draft protocol must not be judged by the v1 parser.
// Passing proves possession of the pinned candidate key for these responses;
// it does not authenticate operator custody, clock provenance, or independence.
// Never copy this candidate key into production trust config.
import { createHash } from "node:crypto";
import { connect as netConnect } from "node:net";
import { Duplex } from "node:stream";
import { queryAndVerifyRoughtimeV1Tcp } from "../roughtime-rfc10049-tcp-transport.js";
import { queryAndVerifyRoughtimeV1Udp } from "../roughtime-rfc10049-udp-transport.js";

const HOST = "roughtime.gnpk.zip";
const ROOT_KEY_BASE64 = "nfvS0Ds8q3bSIgwDmnNn+xPUj68K5W4upHuJIJ/QrSM=";
const ROOT_KEY = new Uint8Array(Buffer.from(ROOT_KEY_BASE64, "base64"));
const MAX_UNCERTAINTY_MS = 10_000;
const ENDPOINTS = [
  { transport: "udp", port: 5319 },
  { transport: "tcp", port: 5319 },
  { transport: "udp", port: 2002 }
];

function connectTcp({ hostname, port }) {
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host: hostname, port });
    const onError = error => {
      socket.destroy();
      reject(error);
    };
    socket.once("error", onError);
    socket.once("connect", () => {
      socket.off("error", onError);
      const streams = Duplex.toWeb(socket);
      resolve({
        readable: streams.readable,
        writable: streams.writable,
        close: () => socket.destroy()
      });
    });
  });
}

if (ROOT_KEY.byteLength !== 32) {
  throw new Error("Candidate root key is not a 32-byte Ed25519 public key");
}

const fingerprint = createHash("sha256").update(ROOT_KEY).digest("hex");
const startedAt = Date.now();
const results = [];
for (const endpoint of ENDPOINTS) {
  const started = Date.now();
  const common = {
    hostname: HOST,
    port: endpoint.port,
    rootPublicKey: ROOT_KEY,
    timeoutMs: 5_000,
    maxUncertaintyMs: MAX_UNCERTAINTY_MS
  };
  const result = endpoint.transport === "tcp"
    ? await queryAndVerifyRoughtimeV1Tcp({
        ...common,
        connect: connectTcp,
        retry: { maxAttempts: 1 }
      })
    : await queryAndVerifyRoughtimeV1Udp({
        ...common,
        maxAttempts: 1
      });
  results.push({
    endpoint: `${HOST}:${endpoint.port}`,
    transport: endpoint.transport,
    protocol: "RFC 10049 v1",
    nonceBoundFreshRequest: true,
    elapsedMs: Date.now() - started,
    cryptographicVerification: result.ok ? "PASS" : "FAIL",
    ...(result.ok ? {
      timestampMs: result.timestampMs,
      uncertaintyMs: result.uncertaintyMs,
      lowerBoundMs: result.lowerBoundMs,
      upperBoundMs: result.upperBoundMs
    } : { reason: result.reason })
  });
}

const passed = results.filter(result => result.cryptographicVerification === "PASS").length;
const report = {
  candidate: HOST,
  rootKeySource: "upstream maintainer-merged ecosystem entry; operator custody and clock provenance pending",
  rootKeySha256: fingerprint,
  totalEndpoints: ENDPOINTS.length,
  passed,
  failed: ENDPOINTS.length - passed,
  elapsedMs: Date.now() - startedAt,
  results,
  trustDisposition: "CANDIDATE ONLY — NOT APPROVED FOR QUORUM OR PRODUCTION"
};
process.stdout.write(JSON.stringify(report, null, 2) + "\n");
if (passed !== ENDPOINTS.length) process.exitCode = 1;

// This live probe is intentionally isolated from production trust configuration.
