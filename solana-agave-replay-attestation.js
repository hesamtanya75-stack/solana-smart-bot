import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";

const DEFAULT_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_DEPTH = 64;
const DEFAULT_MAX_NODES = 100_000;

function fail(reason) {
  return Object.freeze({
    ok: false,
    status: "producer-attestation-unverified",
    reason,
    signatureVerified: false,
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    execution: "not-authorized"
  });
}

function canonicalJson(value, limits = {}) {
  const maxDepth = limits.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxNodes = limits.maxNodes ?? DEFAULT_MAX_NODES;
  const seen = new WeakSet();
  let nodes = 0;

  function encode(item, depth) {
    nodes += 1;
    if (nodes > maxNodes) throw new RangeError("Canonical payload node limit exceeded");
    if (depth > maxDepth) throw new RangeError("Canonical payload nesting limit exceeded");

    if (item === null || typeof item === "boolean" || typeof item === "string") {
      return JSON.stringify(item);
    }
    if (typeof item === "number") {
      if (!Number.isSafeInteger(item)) throw new TypeError("Only safe integer numbers are canonical");
      return String(item);
    }
    if (typeof item !== "object") throw new TypeError("Payload contains a non-JSON value");
    if (seen.has(item)) throw new TypeError("Payload contains a cycle");
    seen.add(item);

    try {
      if (Array.isArray(item)) {
        const ownKeys = Reflect.ownKeys(item);
        const keys = Object.keys(item);
        if (ownKeys.some(key => typeof key !== "string") ||
            ownKeys.length !== item.length + 1 ||
            ownKeys.filter(key => key !== "length").length !== item.length ||
            keys.length !== item.length ||
            keys.some((key, index) => key !== String(index))) {
          throw new TypeError("Payload arrays must be dense JSON arrays without symbols or extra properties");
        }
        for (const key of keys) {
          const descriptor = Object.getOwnPropertyDescriptor(item, key);
          if (!descriptor || !descriptor.enumerable || !Object.prototype.hasOwnProperty.call(descriptor, "value")) {
            throw new TypeError("Payload arrays cannot contain accessors or hidden values");
          }
        }
        return "[" + keys.map(key => encode(item[key], depth + 1)).join(",") + "]";
      }

      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new TypeError("Payload objects must be plain JSON objects");
      }
      const ownKeys = Reflect.ownKeys(item);
      if (ownKeys.some(key => typeof key !== "string")) {
        throw new TypeError("Payload objects cannot contain symbol keys");
      }
      const keys = Object.keys(item).sort();
      if (keys.length !== ownKeys.length) {
        throw new TypeError("Payload objects cannot contain hidden properties");
      }
      return "{" + keys.map(key => {
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor || !descriptor.enumerable ||
            !Object.prototype.hasOwnProperty.call(descriptor, "value")) {
          throw new TypeError("Payload objects cannot contain accessors");
        }
        const encodedKey = JSON.stringify(key);
        return encodedKey + ":" + encode(descriptor.value, depth + 1);
      }).join(",") + "}";
    } finally {
      seen.delete(item);
    }
  }

  return encode(value, 0);
}

function exactDataObject(value, expectedKeys) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== expectedKeys.length ||
      ownKeys.some(key => typeof key !== "string" || !expectedKeys.includes(key))) return null;
  const output = Object.create(null);
  for (const key of expectedKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable ||
        !Object.prototype.hasOwnProperty.call(descriptor, "value")) return null;
    output[key] = descriptor.value;
  }
  return output;
}

function resolveTrustedKey(trustedKeys, keyId) {
  if (trustedKeys instanceof Map) return Map.prototype.get.call(trustedKeys, keyId);
  if (!trustedKeys || typeof trustedKeys !== "object" || Array.isArray(trustedKeys)) {
    return undefined;
  }
  const prototype = Object.getPrototypeOf(trustedKeys);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(trustedKeys, keyId);
  if (!descriptor || !descriptor.enumerable ||
      !Object.prototype.hasOwnProperty.call(descriptor, "value")) return undefined;
  return descriptor.value;
}

/**
 * Verify a detached Ed25519 signature over a deterministic JSON payload.
 *
 * The caller must supply an independently governed key registry. This primitive
 * deliberately does not claim that a valid signature proves historical replay,
 * producer isolation, or authorization to execute.
 */
function verifyAgaveReplayAttestationInternal({
  payload,
  attestation,
  trustedKeys,
  maxPayloadBytes = DEFAULT_MAX_PAYLOAD_BYTES
} = {}) {
  if (!Number.isSafeInteger(maxPayloadBytes) || maxPayloadBytes < 1 ||
      maxPayloadBytes > DEFAULT_MAX_PAYLOAD_BYTES) {
    return fail("Invalid attestation payload byte limit");
  }
  const allowedFields = ["algorithm", "keyId", "payloadSha256", "schemaVersion", "signatureBase64"];
  const envelope = exactDataObject(attestation, allowedFields);
  if (!envelope) {
    return fail("Attestation envelope is missing, accessor-backed, or has unsupported fields");
  }
  if (envelope.schemaVersion !== 1 || envelope.algorithm !== "Ed25519" ||
      typeof envelope.keyId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(envelope.keyId) ||
      typeof envelope.payloadSha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(envelope.payloadSha256) ||
      typeof envelope.signatureBase64 !== "string" ||
      envelope.signatureBase64.length !== 88 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(envelope.signatureBase64)) {
    return fail("Attestation envelope fields are invalid");
  }

  let bytes;
  try {
    bytes = Buffer.from(canonicalJson(payload), "utf8");
  } catch {
    return fail("Payload is not safely canonicalizable");
  }
  if (bytes.byteLength > maxPayloadBytes) return fail("Canonical payload byte limit exceeded");

  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== envelope.payloadSha256) return fail("Payload digest mismatch");

  const signature = Buffer.from(envelope.signatureBase64, "base64");
  if (signature.toString("base64") !== envelope.signatureBase64 || signature.byteLength !== 64) {
    return fail("Ed25519 signature encoding is invalid");
  }

  const trustedKey = resolveTrustedKey(trustedKeys, envelope.keyId);
  if (!trustedKey) return fail("Attestation key ID is not in the supplied trust registry");

  try {
    if ((trustedKey && typeof trustedKey === "object" && trustedKey.type === "private") ||
        (typeof trustedKey === "string" && /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(trustedKey)) ||
        (trustedKey && typeof trustedKey === "object" && trustedKey.d !== undefined)) {
      return fail("Trust registry must contain public keys only");
    }
    const publicKey = createPublicKey(trustedKey);
    if (publicKey.type !== "public" || publicKey.asymmetricKeyType !== "ed25519") {
      return fail("Trusted key is not an Ed25519 public key");
    }
    if (!verifySignature(null, bytes, publicKey, signature)) {
      return fail("Ed25519 signature verification failed");
    }
  } catch {
    return fail("Trusted public key could not be used for verification");
  }

  return Object.freeze({
    ok: true,
    status: "producer-signature-valid-untrusted",
    keyId: envelope.keyId,
    payloadSha256: digest,
    signatureVerified: true,
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    execution: "not-authorized"
  });
}

export { canonicalJson as canonicalizeAgaveReplayPayload };


/**
 * Catch hostile Proxy reflection traps and unexpected inspection failures at the
 * public verifier boundary. Untrusted attestation input must fail closed.
 */
export function verifyAgaveReplayAttestation(input = {}) {
  try {
    return verifyAgaveReplayAttestationInternal(input);
  } catch {
    return fail("Replay attestation inspection failed on an unsupported or hostile object");
  }
}
