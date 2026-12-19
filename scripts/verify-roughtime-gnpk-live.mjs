// One-shot live qualification probe for the documented gnpk.zip candidate.
// The key below is third-party ecosystem-list evidence only. A successful
// signature check proves possession of this key for this response; it does not
// authenticate the operator, key custody, upstream clock, or independence.
// Never copy this candidate key into production trusted configuration.
import { createHash } from "node:crypto";
import { connect as netConnect } from "node:net";
import { Duplex } from "node:stream";
import { queryAndVerifyRoughtimeV1Tcp } from "../roughtime-rfc10049-tcp-transport.js";

const HOST = "roughtime.gnpk.zip";
const PORT = 5319;
const ROOT_KEY_BASE64 = "nfvS0Ds8q3bSIgwDmnNn+xPUj68K5W4upHuJIJ/QrSM=";
const ROOT_KEY = new Uint8Array(Buffer.from(ROOT_KEY_BASE64, "base64"));
const MAX_UNCERTAINTY_MS = 10_000;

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
const result = await queryAndVerifyRoughtimeV1Tcp({
  hostname: HOST,
  port: PORT,
  rootPublicKey: ROOT_KEY,
  connect: connectTcp,
  timeoutMs: 5_000,
  maxUncertaintyMs: MAX_UNCERTAINTY_MS,
  retry: { maxAttempts: 1 }
});

const report = {
  endpoint: `${HOST}:${PORT}`,
  transport: "tcp",
  protocol: "RFC 10049 v1",
  rootKeySource: "third-party ecosystem inventory; operator attestation pending",
  rootKeySha256: fingerprint,
  nonceBoundFreshRequest: true,
  elapsedMs: Date.now() - startedAt,
  cryptographicVerification: result.ok ? "PASS" : "FAIL",
  ...(result.ok ? {
    timestampMs: result.timestampMs,
    uncertaintyMs: result.uncertaintyMs,
    lowerBoundMs: result.lowerBoundMs,
    upperBoundMs: result.upperBoundMs
  } : { reason: result.reason }),
  trustDisposition: "CANDIDATE ONLY — NOT APPROVED FOR QUORUM OR PRODUCTION"
};
process.stdout.write(JSON.stringify(report, null, 2) + "\n");
if (!result.ok) process.exitCode = 1;

// Live probe is intentionally isolated from production trust configuration.
