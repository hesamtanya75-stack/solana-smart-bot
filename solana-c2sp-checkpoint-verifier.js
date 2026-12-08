import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";

const ED25519_VKEY_TYPE = 0x04;
const ED25519_PUBLIC_KEY_BYTES = 32;
const ED25519_SIGNATURE_BYTES = 64;
const TIMESTAMP_BYTES = 8;
const KEY_ID_BYTES = 4;
const MAX_CHECKPOINT_BYTES = 65536;
const MAX_SIGNATURES = 64;
const MAX_WITNESSES = 16;
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const HEX_KEY_ID = /^[a-f0-9]{8}$/;

function failure(code) {
  return Object.freeze({ ok: false, code, verifiedWitnesses: Object.freeze([]) });
}

function strictBase64(value) {
  if (typeof value !== "string" || value.length === 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return null;
  const decoded = Buffer.from(value, "base64");
  return decoded.toString("base64") === value ? decoded : null;
}

function ownDataValue(object, key) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor || !descriptor.enumerable ||
      !Object.prototype.hasOwnProperty.call(descriptor, "value")) return null;
  return descriptor.value;
}

function copyWitnesses(value) {
  try {
    if (!Array.isArray(value)) return null;
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    if (!lengthDescriptor || !Object.prototype.hasOwnProperty.call(lengthDescriptor, "value")) return null;
    const length = lengthDescriptor.value;
    if (!Number.isInteger(length) || length < 2 || length > MAX_WITNESSES) return null;
    const keys = Reflect.ownKeys(value);
    if (keys.length !== length + 1 || !keys.includes("length")) return null;

    const copied = [];
    for (let i = 0; i < length; i += 1) {
      const itemDescriptor = Object.getOwnPropertyDescriptor(value, String(i));
      if (!itemDescriptor || !Object.prototype.hasOwnProperty.call(itemDescriptor, "value")) return null;
      const item = itemDescriptor.value;
      if (!item || typeof item !== "object") return null;
      const name = ownDataValue(item, "name");
      const administrativeDomain = ownDataValue(item, "administrativeDomain");
      const vkey = ownDataValue(item, "vkey");
      if (typeof name !== "string" || typeof administrativeDomain !== "string" || typeof vkey !== "string") return null;
      if (name.length === 0 || name.length > 255 || /[\s+\u0000-\u001f]/u.test(name)) return null;
      if (!DOMAIN_PATTERN.test(administrativeDomain)) return null;

      const firstSeparator = vkey.indexOf("+");
      const secondSeparator = vkey.indexOf("+", firstSeparator + 1);
      if (firstSeparator <= 0 || secondSeparator <= firstSeparator + 1 ||
          vkey.slice(0, firstSeparator) !== name) return null;
      const keyId = vkey.slice(firstSeparator + 1, secondSeparator);
      if (!HEX_KEY_ID.test(keyId)) return null;
      const keyBlob = strictBase64(vkey.slice(secondSeparator + 1));
      if (!keyBlob || keyBlob.length !== ED25519_PUBLIC_KEY_BYTES + 1 ||
          keyBlob[0] !== ED25519_VKEY_TYPE) return null;

      const publicKeyBytes = keyBlob.subarray(1);
      const expectedKeyId = createHash("sha256")
        .update(Buffer.from(name, "utf8"))
        .update(Buffer.from([0x0a, ED25519_VKEY_TYPE]))
        .update(publicKeyBytes)
        .digest()
        .subarray(0, KEY_ID_BYTES)
        .toString("hex");
      if (expectedKeyId !== keyId) return null;

      const publicKey = createPublicKey({
        key: Buffer.concat([SPKI_ED25519_PREFIX, publicKeyBytes]),
        format: "der",
        type: "spki"
      });
      copied.push(Object.freeze({ name, administrativeDomain, keyId, publicKey }));
    }

    if (new Set(copied.map(w => w.name)).size !== copied.length ||
        new Set(copied.map(w => w.administrativeDomain)).size !== copied.length ||
        new Set(copied.map(w => w.keyId)).size !== copied.length) return null;
    return copied;
  } catch {
    return null;
  }
}

function parseCheckpoint(checkpoint, expectedOrigin) {
  if (typeof checkpoint !== "string" ||
      Buffer.byteLength(checkpoint, "utf8") > MAX_CHECKPOINT_BYTES ||
      !checkpoint.endsWith("\n") || checkpoint.includes("\r") ||
      /[\u0000-\u0008\u000b-\u001f]/u.test(checkpoint)) return null;

  const lines = checkpoint.split("\n");
  const separator = lines.indexOf("");
  if (separator < 3 || lines.at(-1) !== "" ||
      lines.slice(separator + 1, -1).some(line => line.length === 0)) return null;

  const bodyLines = lines.slice(0, separator);
  if (bodyLines[0] !== expectedOrigin || !/^(0|[1-9][0-9]*)$/.test(bodyLines[1])) return null;
  const size = BigInt(bodyLines[1]);
  if (size > 0x7fffffffffffffffn) return null;
  const root = strictBase64(bodyLines[2]);
  if (!root || root.length !== 32 || bodyLines.slice(3).some(line => line.length === 0)) return null;

  const signatureLines = lines.slice(separator + 1, -1);
  if (signatureLines.length === 0 || signatureLines.length > MAX_SIGNATURES) return null;
  return { body: `${bodyLines.join("\n")}\n`, signatureLines };
}

/**
 * Verify a quorum of independently administered C2SP Ed25519 checkpoint cosigners.
 * Witness names, administrative domains, and vkeys must be pinned out of band.
 * This verifies witness cosignatures only; callers must separately verify the log's
 * own checkpoint signature, inclusion/consistency proofs, and trust-policy provenance.
 */
export function verifyC2spCheckpointWitnessQuorum({
  checkpoint,
  expectedOrigin,
  witnesses,
  quorum = 2,
  maxWitnessSkewSeconds = 30
} = {}) {
  if (typeof expectedOrigin !== "string" || expectedOrigin.length === 0 ||
      !Number.isSafeInteger(quorum) || quorum < 2 ||
      !Number.isSafeInteger(maxWitnessSkewSeconds) || maxWitnessSkewSeconds < 0) {
    return failure("invalid-policy");
  }

  const trusted = copyWitnesses(witnesses);
  if (!trusted || quorum > trusted.length) return failure("invalid-witness-policy");
  const parsed = parseCheckpoint(checkpoint, expectedOrigin);
  if (!parsed) return failure("invalid-checkpoint");

  const byName = new Map(trusted.map(w => [w.name, w]));
  const verified = [];
  const seen = new Set();
  for (const line of parsed.signatureLines) {
    const match = /^— ([^\s+]+) ([A-Za-z0-9+/]+={0,2})$/u.exec(line);
    if (!match) return failure("malformed-signature-line");
    const [, name, encoded] = match;
    const witness = byName.get(name);
    if (!witness) continue;

    const raw = strictBase64(encoded);
    if (!raw || raw.length !== KEY_ID_BYTES + TIMESTAMP_BYTES + ED25519_SIGNATURE_BYTES) {
      return failure("malformed-trusted-signature");
    }
    const keyId = raw.subarray(0, KEY_ID_BYTES).toString("hex");
    if (keyId !== witness.keyId) continue;
    if (seen.has(name)) return failure("duplicate-witness-signature");

    const timestampBig = raw.readBigUInt64BE(KEY_ID_BYTES);
    if (timestampBig === 0n || timestampBig > 0x7fffffffffffffffn) {
      return failure("invalid-witness-timestamp");
    }
    const timestamp = Number(timestampBig);
    const message = Buffer.concat([
      Buffer.from(`cosignature/v1\ntime ${timestamp}\n`, "utf8"),
      Buffer.from(parsed.body, "utf8")
    ]);
    const signature = raw.subarray(KEY_ID_BYTES + TIMESTAMP_BYTES);
    if (!verifySignature(null, message, witness.publicKey, signature)) {
      return failure("invalid-trusted-witness-signature");
    }

    seen.add(name);
    verified.push(Object.freeze({
      name: witness.name,
      administrativeDomain: witness.administrativeDomain,
      keyId: witness.keyId,
      timestamp
    }));
  }

  if (verified.length < quorum) return failure("witness-quorum-not-met");
  const timestamps = verified.map(w => w.timestamp);
  const timeSkewSeconds = Math.max(...timestamps) - Math.min(...timestamps);
  if (timeSkewSeconds > maxWitnessSkewSeconds) return failure("witness-time-skew-exceeded");

  return Object.freeze({
    ok: true,
    code: "verified",
    origin: expectedOrigin,
    treeSize: parsed.body.split("\n")[1],
    verifiedWitnesses: Object.freeze(verified),
    quorum,
    timeSkewSeconds
  });
}
