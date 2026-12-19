// Pure RFC 10049 (Roughtime version 1) packet construction and verification.
// This module performs no network I/O. A separate trusted gateway must transport
// packets and must never delegate signature, delegation, or Merkle verification
// to an untrusted relay. Older draft versions are intentionally rejected here.

const PACKET_MAGIC = new Uint8Array([0x52, 0x4f, 0x55, 0x47, 0x48, 0x54, 0x49, 0x4d]); // ROUGHTIM
const MAX_PACKET_BYTES = 65_507;
const MAX_TAGS = 64;
const MAX_PATH_NODES = 32;
const VERSION = 1;
const RESPONSE_CONTEXT = new TextEncoder().encode("Roughtime v1 response signature\0");
const DELEGATION_CONTEXT = new TextEncoder().encode("Roughtime v1 delegation signature\0");

function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

function concatBytes(...parts) {
  const arrays = parts.map(asBytes);
  if (arrays.some(part => !part)) throw new TypeError("Expected byte arrays");
  const total = arrays.reduce((sum, part) => sum + part.byteLength, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of arrays) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

function readU32(bytes, offset) {
  if (offset < 0 || offset + 4 > bytes.byteLength) throw new RangeError("Truncated uint32");
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true);
}

function readU64(bytes, offset) {
  if (offset < 0 || offset + 8 > bytes.byteLength) throw new RangeError("Truncated uint64");
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset, true);
}

function writeU32(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
}

function writeU64(value) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value), true);
  return bytes;
}

function tagNumber(tag) {
  if (typeof tag !== "string" || !/^[A-Z]{1,4}$/.test(tag)) {
    throw new TypeError("Invalid Roughtime tag");
  }
  const bytes = new Uint8Array(4);
  for (let i = 0; i < tag.length; i++) bytes[i] = tag.charCodeAt(i);
  return new DataView(bytes.buffer).getUint32(0, true);
}

function decodeTag(bytes, offset) {
  const raw = bytes.subarray(offset, offset + 4);
  let value = "";
  let padding = false;
  for (const byte of raw) {
    if (byte === 0) {
      padding = true;
      continue;
    }
    if (padding || byte < 0x41 || byte > 0x5a) throw new TypeError("Invalid Roughtime tag encoding");
    value += String.fromCharCode(byte);
  }
  if (!value) throw new TypeError("Empty Roughtime tag");
  return value;
}

function parseMessage(input) {
  const bytes = asBytes(input);
  if (!bytes || bytes.byteLength < 8) throw new TypeError("Roughtime message is truncated");
  const count = readU32(bytes, 0);
  if (count < 1 || count > MAX_TAGS) throw new TypeError("Roughtime tag count is invalid");
  const headerBytes = 8 * count;
  if (headerBytes > bytes.byteLength) throw new TypeError("Roughtime message header is truncated");

  const offsets = [0];
  for (let i = 0; i < count - 1; i++) offsets.push(readU32(bytes, 4 + 4 * i));
  const tagStart = 4 + 4 * (count - 1);
  const tags = [];
  let previousTagNumber = -1;
  for (let i = 0; i < count; i++) {
    const numeric = readU32(bytes, tagStart + 4 * i);
    if (numeric <= previousTagNumber) throw new TypeError("Roughtime tags are duplicated or not sorted");
    previousTagNumber = numeric;
    tags.push(decodeTag(bytes, tagStart + 4 * i));
  }

  const valuesLength = bytes.byteLength - headerBytes;
  let previousOffset = 0;
  for (const offset of offsets) {
    if (!Number.isSafeInteger(offset) || offset % 4 !== 0 ||
        offset < previousOffset || offset > valuesLength) {
      throw new TypeError("Roughtime value offsets are invalid");
    }
    previousOffset = offset;
  }

  const fields = new Map();
  for (let i = 0; i < count; i++) {
    const start = headerBytes + offsets[i];
    const end = headerBytes + (i + 1 < count ? offsets[i + 1] : valuesLength);
    fields.set(tags[i], bytes.slice(start, end));
  }
  return fields;
}

function parsePacket(input) {
  const bytes = asBytes(input);
  if (!bytes || bytes.byteLength < 12 || bytes.byteLength > MAX_PACKET_BYTES) {
    throw new TypeError("Roughtime packet length is invalid");
  }
  for (let i = 0; i < PACKET_MAGIC.length; i++) {
    if (bytes[i] !== PACKET_MAGIC[i]) throw new TypeError("Roughtime packet magic is invalid");
  }
  const messageLength = readU32(bytes, 8);
  if (messageLength !== bytes.byteLength - 12) {
    throw new TypeError("Roughtime packet message length does not match packet bytes");
  }
  return { packet: bytes, message: bytes.slice(12), fields: parseMessage(bytes.subarray(12)) };
}

function required(fields, tag, length) {
  const value = fields.get(tag);
  if (!value || (length !== undefined && value.byteLength !== length)) {
    throw new TypeError("Roughtime field " + tag + " is missing or has an invalid length");
  }
  return value;
}

function uint32Field(fields, tag) {
  return readU32(required(fields, tag, 4), 0);
}

function uint64Field(fields, tag) {
  return readU64(required(fields, tag, 8), 0);
}

function versionList(value, label) {
  if (value.byteLength < 4 || value.byteLength % 4 !== 0 || value.byteLength > 32 * 4) {
    throw new TypeError("Roughtime " + label + " version list is invalid");
  }
  const versions = [];
  let previous = -1;
  for (let offset = 0; offset < value.byteLength; offset += 4) {
    const version = readU32(value, offset);
    if (version <= previous) throw new TypeError("Roughtime versions are duplicated or not sorted");
    previous = version;
    versions.push(version);
  }
  return versions;
}

async function sha512First32(input) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-512", asBytes(input)));
  return digest.slice(0, 32);
}

async function verifyEd25519(publicKeyBytes, signatureBytes, context, signedBytes) {
  if (publicKeyBytes.byteLength !== 32 || signatureBytes.byteLength !== 64) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw", publicKeyBytes, { name: "Ed25519" }, false, ["verify"]
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" }, key, signatureBytes, concatBytes(context, signedBytes)
    );
  } catch {
    return false;
  }
}

function equalBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  let difference = 0;
  for (let i = 0; i < a.byteLength; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

function nonceBytes(value) {
  if (typeof value === "string" && /^[a-f0-9]{64}$/i.test(value)) {
    return Uint8Array.from(value.match(/../g), byte => Number.parseInt(byte, 16));
  }
  const bytes = asBytes(value);
  return bytes?.byteLength === 32 ? bytes : null;
}

function encodeMessage(entries) {
  const normalized = entries.map(([tag, value]) => ({
    tag,
    numeric: tagNumber(tag),
    value: asBytes(value)
  })).sort((a, b) => a.numeric - b.numeric);
  if (!normalized.length || normalized.length > MAX_TAGS) throw new TypeError("Invalid Roughtime message entries");
  for (let i = 0; i < normalized.length; i++) {
    if (!normalized[i].value || normalized[i].value.byteLength % 4 !== 0 ||
        (i && normalized[i - 1].numeric === normalized[i].numeric)) {
      throw new TypeError("Roughtime message values must be unique and four-byte aligned");
    }
  }
  const headerLength = 8 * normalized.length;
  const offsets = [];
  let valueLength = 0;
  for (let i = 0; i < normalized.length - 1; i++) {
    valueLength += normalized[i].value.byteLength;
    offsets.push(writeU32(valueLength));
  }
  valueLength += normalized[normalized.length - 1].value.byteLength;
  const header = concatBytes(
    writeU32(normalized.length),
    ...offsets,
    ...normalized.map(entry => writeU32(entry.numeric))
  );
  const values = concatBytes(...normalized.map(entry => entry.value));
  if (header.byteLength !== headerLength) throw new Error("Roughtime header construction failed");
  return concatBytes(header, values);
}

function packetForMessage(message) {
  return concatBytes(PACKET_MAGIC, writeU32(message.byteLength), message);
}

/** Build an RFC 10049 version-1 request with an authenticated server-key hint. */
export async function createRoughtimeV1Request({ nonce, rootPublicKey, targetPacketBytes = 1024 } = {}) {
  const nonceValue = nonceBytes(nonce);
  const rootKey = asBytes(rootPublicKey);
  if (!nonceValue || !rootKey || rootKey.byteLength !== 32 ||
      !Number.isSafeInteger(targetPacketBytes) || targetPacketBytes < 1024 ||
      targetPacketBytes > MAX_PACKET_BYTES) {
    throw new TypeError("Roughtime v1 request configuration is invalid");
  }
  const serverKeyHint = await sha512First32(concatBytes(new Uint8Array([0xff]), rootKey));
  const fixedEntries = [
    ["VER", writeU32(VERSION)],
    ["NONC", nonceValue],
    ["TYPE", writeU32(0)],
    ["SRV", serverKeyHint]
  ];
  const baseMessageLength = 8 * 5 + fixedEntries.reduce((sum, entry) => sum + entry[1].byteLength, 0);
  const paddingLength = targetPacketBytes - 12 - baseMessageLength;
  if (paddingLength < 0 || paddingLength % 4 !== 0) throw new TypeError("Roughtime request target size is invalid");
  const message = encodeMessage([...fixedEntries, ["ZZZZ", new Uint8Array(paddingLength)]]);
  const packet = packetForMessage(message);
  if (packet.byteLength !== targetPacketBytes) throw new Error("Roughtime request size invariant failed");
  return packet;
}

/**
 * Verify an RFC 10049 version-1 response, including root delegation,
 * online response signature, nonce, and request Merkle inclusion proof.
 * This does not prove that the operator's clock is correct or independent.
 */
export async function verifyRoughtimeV1Response({
  requestPacket,
  responsePacket,
  expectedNonce,
  rootPublicKey,
  maxUncertaintyMs = 10_000
} = {}) {
  try {
    const request = parsePacket(requestPacket);
    const response = parsePacket(responsePacket);
    if (response.packet.byteLength > request.packet.byteLength) {
      throw new TypeError("Roughtime response packet is larger than its request");
    }
    const nonce = nonceBytes(expectedNonce);
    const rootKey = asBytes(rootPublicKey);
    if (!nonce || !rootKey || rootKey.byteLength !== 32 ||
        !Number.isSafeInteger(maxUncertaintyMs) || maxUncertaintyMs < 1) {
      throw new TypeError("Roughtime v1 verification configuration is invalid");
    }

    const requestNonce = required(request.fields, "NONC", 32);
    if (!equalBytes(requestNonce, nonce) ||
        uint32Field(request.fields, "TYPE") !== 0 ||
        !versionList(required(request.fields, "VER"), "request").includes(VERSION)) {
      throw new TypeError("Roughtime request packet does not match the expected nonce and version");
    }
    const expectedServerHint = await sha512First32(concatBytes(new Uint8Array([0xff]), rootKey));
    if (!equalBytes(required(request.fields, "SRV", 32), expectedServerHint)) {
      throw new TypeError("Roughtime request is not bound to the pinned root key");
    }

    const fields = response.fields;
    if (!equalBytes(required(fields, "NONC", 32), nonce) || uint32Field(fields, "TYPE") !== 1) {
      throw new TypeError("Roughtime response nonce or TYPE is invalid");
    }
    const path = required(fields, "PATH");
    if (path.byteLength % 32 !== 0 || path.byteLength / 32 > MAX_PATH_NODES) {
      throw new TypeError("Roughtime Merkle path length is invalid");
    }
    const index = uint32Field(fields, "INDX");

    const srep = required(fields, "SREP");
    const srepFields = parseMessage(srep);
    if (uint32Field(srepFields, "VER") !== VERSION ||
        !versionList(required(srepFields, "VERS"), "server").includes(VERSION)) {
      throw new TypeError("Roughtime response version is unsupported");
    }
    const radiusSeconds = uint32Field(srepFields, "RADI");
    const midpointSeconds = uint64Field(srepFields, "MIDP");
    const root = required(srepFields, "ROOT", 32);
    if (radiusSeconds < 1 || radiusSeconds * 1000 > maxUncertaintyMs) {
      throw new TypeError("Roughtime uncertainty radius exceeds the configured bound");
    }

    const certificate = parseMessage(required(fields, "CERT"));
    const delegation = required(certificate, "DELE");
    const delegationSignature = required(certificate, "SIG", 64);
    if (!await verifyEd25519(rootKey, delegationSignature, DELEGATION_CONTEXT, delegation)) {
      throw new TypeError("Roughtime root delegation signature verification failed");
    }
    const delegationFields = parseMessage(delegation);
    const onlineKey = required(delegationFields, "PUBK", 32);
    const mint = uint64Field(delegationFields, "MINT");
    const maxt = uint64Field(delegationFields, "MAXT");
    if (mint > maxt || midpointSeconds < mint || midpointSeconds > maxt) {
      throw new TypeError("Roughtime midpoint is outside the delegated key validity interval");
    }

    if (!await verifyEd25519(
      onlineKey, required(fields, "SIG", 64), RESPONSE_CONTEXT, srep
    )) {
      throw new TypeError("Roughtime response signature verification failed");
    }

    let merkle = await sha512First32(concatBytes(new Uint8Array([0]), request.packet));
    let remainingIndex = index;
    for (let offset = 0; offset < path.byteLength; offset += 32) {
      const sibling = path.slice(offset, offset + 32);
      merkle = (remainingIndex & 1) === 0
        ? await sha512First32(concatBytes(new Uint8Array([1]), merkle, sibling))
        : await sha512First32(concatBytes(new Uint8Array([1]), sibling, merkle));
      remainingIndex >>>= 1;
    }
    if (remainingIndex !== 0 || !equalBytes(merkle, root)) {
      throw new TypeError("Roughtime request Merkle inclusion proof failed");
    }

    const timestampMs = Number(midpointSeconds * 1000n);
    const uncertaintyMs = radiusSeconds * 1000;
    const lowerBoundMs = timestampMs - uncertaintyMs;
    const upperBoundMs = timestampMs + uncertaintyMs;
    if (![timestampMs, lowerBoundMs, upperBoundMs].every(Number.isSafeInteger)) {
      throw new TypeError("Roughtime timestamp interval exceeds the safe integer range");
    }
    return {
      ok: true,
      version: VERSION,
      timestampMs,
      uncertaintyMs,
      lowerBoundMs,
      upperBoundMs,
      index
    };
  } catch (error) {
    return { ok: false, reason: String(error?.message || "Roughtime v1 verification failed") };
  }
}


/** Derive the next RFC 10049 probe nonce from the complete previous response. */
export async function deriveRoughtimeV1ChainedNonce({ previousResponsePacket, randomBytes } = {}) {
  const response = asBytes(previousResponsePacket);
  const random = asBytes(randomBytes);
  if (!response || response.byteLength < 12 || !random || random.byteLength !== 32) {
    throw new TypeError("Roughtime chained nonce inputs are invalid");
  }
  return sha512First32(concatBytes(response, random));
}

/**
 * Verify the RFC 10049 measurement sequence: three distinct operators queried
 * sequentially twice in the same order, with response-derived nonces and
 * causal-order checks. The caller performs transport and supplies CSPRNG bytes.
 */
export async function verifyRoughtimeV1TwoRoundSequence({
  firstNonce,
  samples,
  maxUncertaintyMs = 10_000
} = {}) {
  try {
    const initialNonce = nonceBytes(firstNonce);
    if (!initialNonce || !Array.isArray(samples) || samples.length !== 6) {
      throw new TypeError("Roughtime measurement sequence must contain six ordered samples and a 32-byte first nonce");
    }

    const operatorIds = samples.slice(0, 3).map(sample => sample?.operatorId);
    if (!operatorIds.every(id => typeof id === "string" && /^[a-z0-9][a-z0-9.-]{2,127}$/.test(id)) ||
        new Set(operatorIds).size !== 3) {
      throw new TypeError("Roughtime measurement sequence requires three distinct operator identities");
    }
    const firstRoundRoots = samples.slice(0, 3).map(sample => asBytes(sample?.rootPublicKey));
    if (firstRoundRoots.some(root => !root || root.byteLength !== 32) ||
        new Set(firstRoundRoots.map(root => Array.from(root).join(","))).size !== 3) {
      throw new TypeError("Roughtime measurement sequence requires three distinct pinned root public keys");
    }
    for (let i = 0; i < 3; i++) {
      if (samples[i + 3]?.operatorId !== operatorIds[i] ||
          !equalBytes(asBytes(samples[i].rootPublicKey), asBytes(samples[i + 3]?.rootPublicKey))) {
        throw new TypeError("Roughtime second measurement round must repeat the same operators, order, and pinned roots");
      }
    }

    const verifiedSamples = [];
    const usedRandomValues = new Set([Array.from(initialNonce).join(",")]);
    let expectedNonce = initialNonce;
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i];
      const verified = await verifyRoughtimeV1Response({
        requestPacket: sample.requestPacket,
        responsePacket: sample.responsePacket,
        expectedNonce,
        rootPublicKey: sample.rootPublicKey,
        maxUncertaintyMs
      });
      if (!verified.ok) {
        return { ok: false, reason: "Roughtime sample " + (i + 1) + " (" + sample.operatorId + ") failed: " + verified.reason };
      }
      verifiedSamples.push({ ...verified, operatorId: sample.operatorId });
      if (i < samples.length - 1) {
        const random = asBytes(sample.randomBytes);
        if (!random || random.byteLength !== 32) {
          throw new TypeError("Each chained Roughtime probe requires a 32-byte random value");
        }
        const randomIdentity = Array.from(random).join(",");
        if (usedRandomValues.has(randomIdentity)) {
          throw new TypeError("Roughtime chained random values must be unique");
        }
        usedRandomValues.add(randomIdentity);
        expectedNonce = await deriveRoughtimeV1ChainedNonce({
          previousResponsePacket: sample.responsePacket,
          randomBytes: random
        });
      }
    }

    for (let i = 0; i < verifiedSamples.length; i++) {
      for (let j = i + 1; j < verifiedSamples.length; j++) {
        if (verifiedSamples[i].lowerBoundMs > verifiedSamples[j].upperBoundMs) {
          return { ok: false, reason: "Roughtime measurement sequence violates causal time ordering" };
        }
      }
    }

    return {
      ok: true,
      version: VERSION,
      operatorIds,
      samples: verifiedSamples
    };
  } catch (error) {
    return { ok: false, reason: String(error?.message || "Roughtime measurement sequence verification failed") };
  }
}
