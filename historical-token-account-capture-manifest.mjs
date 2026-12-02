import { createHash } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MANIFEST_SCHEMA = "solana-historical-capture-manifest/v1";

function decodeBase58(value, expectedLength) {
  const maxEncodedLength = Math.ceil(expectedLength * Math.log(256) / Math.log(58));
  if (typeof value !== "string" || value.length > maxEncodedLength ||
      !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return null;
  let number = 0n;
  for (const char of value) number = number * 58n + BigInt(BASE58.indexOf(char));
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  for (let index = 0; index < value.length && value[index] === "1"; index++) bytes.unshift(0);
  if (bytes.length !== expectedLength) return null;
  return Uint8Array.from(bytes);
}

function exactDataRecord(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype &&
       Object.getPrototypeOf(value) !== null)) return false;
  const ownKeys = Reflect.ownKeys(value);
  return ownKeys.length === keys.length &&
    ownKeys.every(key => typeof key === "string" && keys.includes(key)) &&
    keys.every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor && "value" in descriptor && descriptor.enumerable;
    });
}


function isDenseDataArray(value, maxLength = Number.MAX_SAFE_INTEGER) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length > maxLength) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== value.length + 1 || !keys.includes("length")) return false;
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) return false;
  }
  return true;
}

function isHash(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function validRootAnchor(value) {
  if (exactDataRecord(value, ["slot", "blockhash"])) return true;
  return exactDataRecord(value, ["id", "slot", "blockhash"]) &&
    typeof value.id === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(value.id);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key =>
      `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function manifestPayload(value) {
  return {
    schema: value.schema,
    operatorPublicKey: value.operatorPublicKey,
    streamId: value.streamId,
    sequenceStart: value.sequenceStart,
    sequenceEnd: value.sequenceEnd,
    eventCount: value.eventCount,
    eventRangeDigest: value.eventRangeDigest,
    previousManifestSha256: value.previousManifestSha256,
    transaction: {
      signature: value.transaction.signature,
      slot: value.transaction.slot,
      transactionIndex: value.transaction.transactionIndex,
      blockhash: value.transaction.blockhash
    },
    coverage: {
      startupSnapshotComplete: value.coverage.startupSnapshotComplete,
      accountUpdatesComplete: value.coverage.accountUpdatesComplete,
      transactionNotificationsComplete: value.coverage.transactionNotificationsComplete,
      gaps: value.coverage.gaps
    },
    rootedChain: value.rootedChain.map(root => ({
      slot: root.slot,
      blockhash: root.blockhash,
      parentSlot: root.parentSlot,
      parentBlockhash: root.parentBlockhash
    }))
  };
}

function reject(reason) {
  return Object.freeze({
    schema: MANIFEST_SCHEMA,
    status: "rejected",
    manifestAuthenticated: false,
    rootedSlotContinuityVerified: false,
    verified: false,
    reason
  });
}

/**
 * Authenticates a signed capture-manifest against verifier-owned trust anchors.
 *
 * The pinned operator key, prior manifest digest/sequence, stream ID and rooted
 * chain anchor MUST come from trusted verifier configuration, never from the
 * submitted evidence. This verifies signed operator attestations and the
 * supplied parent-hash chain; it does not independently prove that a Geyser
 * operator observed every validator event or that the anchor itself is canonical.
 */
function authenticateHistoricalTokenAccountCaptureManifestUnchecked(manifest, trust) {
  const payloadKeys = [
    "schema", "operatorPublicKey", "streamId", "sequenceStart", "sequenceEnd",
    "eventCount", "eventRangeDigest", "previousManifestSha256", "transaction",
    "coverage", "rootedChain"
  ];
  const trustKeys = [
    "pinnedOperatorPublicKey", "expectedStreamId", "expectedNextSequence",
    "expectedPreviousManifestSha256", "rootAnchor"
  ];
  if (!exactDataRecord(manifest, ["payload", "signature"]) ||
      !exactDataRecord(manifest.payload, payloadKeys) ||
      !exactDataRecord(trust, trustKeys) ||
      !validRootAnchor(trust.rootAnchor)) {
    return reject("invalid-manifest-or-trust-envelope");
  }

  const value = manifest.payload;
  const tx = value.transaction;
  const coverage = value.coverage;
  if (!exactDataRecord(tx, ["signature", "slot", "transactionIndex", "blockhash"]) ||
      !exactDataRecord(coverage, [
        "startupSnapshotComplete", "accountUpdatesComplete",
        "transactionNotificationsComplete", "gaps"
      ]) || !isDenseDataArray(value.rootedChain, 4096) ||
      value.rootedChain.length < 1) {
    return reject("invalid-manifest-shape");
  }

  if (value.schema !== MANIFEST_SCHEMA ||
      value.operatorPublicKey !== trust.pinnedOperatorPublicKey ||
      typeof value.streamId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(value.streamId) ||
      typeof trust.expectedStreamId !== "string" ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(trust.expectedStreamId) ||
      value.streamId !== trust.expectedStreamId ||
      !Number.isSafeInteger(value.sequenceStart) || value.sequenceStart < 0 ||
      value.sequenceStart !== trust.expectedNextSequence ||
      !Number.isSafeInteger(value.sequenceEnd) || value.sequenceEnd < value.sequenceStart ||
      !Number.isSafeInteger(value.eventCount) || value.eventCount < 1 ||
      value.sequenceEnd - value.sequenceStart + 1 !== value.eventCount ||
      !isHash(value.eventRangeDigest) ||
      value.previousManifestSha256 !== trust.expectedPreviousManifestSha256 ||
      !isHash(value.previousManifestSha256)) {
    return reject("operator-stream-or-manifest-chain-binding-mismatch");
  }

  for (const root of value.rootedChain) {
    if (!exactDataRecord(root, ["slot", "blockhash", "parentSlot", "parentBlockhash"]) ||
        !Number.isSafeInteger(root.slot) || root.slot < 1 ||
        !Number.isSafeInteger(root.parentSlot) || root.parentSlot < 0 ||
        !decodeBase58(root.blockhash, 32) ||
        !decodeBase58(root.parentBlockhash, 32)) {
      return reject("invalid-manifest-shape");
    }
  }

  if (!decodeBase58(value.operatorPublicKey, 32) ||
      !decodeBase58(tx.signature, 64) ||
      !decodeBase58(tx.blockhash, 32) ||
      !Number.isSafeInteger(tx.slot) || tx.slot < 1 ||
      !Number.isSafeInteger(tx.transactionIndex) || tx.transactionIndex < 0 ||
      coverage.startupSnapshotComplete !== true ||
      coverage.accountUpdatesComplete !== true ||
      coverage.transactionNotificationsComplete !== true ||
      !isDenseDataArray(coverage.gaps, 0) || coverage.gaps.length !== 0 ||
      !Number.isSafeInteger(trust.rootAnchor.slot) || trust.rootAnchor.slot < 0 ||
      !decodeBase58(trust.rootAnchor.blockhash, 32)) {
    return reject("invalid-transaction-coverage-or-trust-anchor");
  }

  const signature = decodeBase58(manifest.signature, 64);
  const publicKey = decodeBase58(value.operatorPublicKey, 32);
  if (!signature || !publicKey) return reject("invalid-operator-signature-encoding");

  let authenticated = false;
  try {
    authenticated = ed25519.verify(
      signature,
      new TextEncoder().encode(canonicalJson(manifestPayload(value))),
      publicKey
    );
  } catch {
    authenticated = false;
  }
  if (!authenticated) return reject("operator-signature-verification-failed");

  let parentSlot = trust.rootAnchor.slot;
  let parentBlockhash = trust.rootAnchor.blockhash;
  let targetRootSeen = false;
  const seenRootBlockhashes = new Set([trust.rootAnchor.blockhash]);
  for (const root of value.rootedChain) {
    if (root.slot <= parentSlot ||
        root.parentSlot !== parentSlot ||
        root.parentBlockhash !== parentBlockhash ||
        seenRootBlockhashes.has(root.blockhash)) {
      return reject("rooted-slot-parent-chain-discontinuity");
    }
    seenRootBlockhashes.add(root.blockhash);
    if (root.slot === tx.slot && root.blockhash === tx.blockhash) targetRootSeen = true;
    parentSlot = root.slot;
    parentBlockhash = root.blockhash;
  }

  if (!targetRootSeen || parentSlot < tx.slot) {
    return reject("target-transaction-not-bound-to-rooted-chain");
  }

  const manifestSha256 = createHash("sha256")
    .update(canonicalJson(manifestPayload(value)))
    .update(".")
    .update(manifest.signature)
    .digest("hex");

  return Object.freeze({
    schema: MANIFEST_SCHEMA,
    status: "authenticated-operator-attestation",
    manifestAuthenticated: true,
    rootedSlotContinuityVerified: true,
    eventRangeDigestRecomputed: false,
    providerEventCompletenessVerified: false,
    rootAnchorCanonicalityVerified: false,
    historicalAccountStateVerified: false,
    verified: false,
    operatorPublicKey: value.operatorPublicKey,
    streamId: value.streamId,
    sequenceStart: value.sequenceStart,
    sequenceEnd: value.sequenceEnd,
    transactionSlot: tx.slot,
    rootedSlot: parentSlot,
    manifestSha256,
    limitations: Object.freeze([
      "operator-signature-authenticates-an-attestation-not-validator-event-completeness",
      "event-range-digest-is-not-recomputed-without-the-underlying-event-log",
      "rooted-chain-is-linked-to-the-configured-anchor-but-anchor-canonicality-is-external",
      "historical-account-state-and-transaction-write-correlation-remain-separate-verification-steps"
    ])
  });
}


/**
 * Copies hostile input using own data descriptors only. In particular, no
 * Proxy get trap or accessor is used to obtain a value after its descriptor
 * has been inspected. Reflection traps can still throw, so callers fail closed.
 */
class ManifestInputShapeError extends Error {}

function snapshotManifestInput(value, limits = { nodes: 0 }) {
  const maxNodes = 20000;
  const maxDepth = 12;
  function visit(input, depth) {
    limits.nodes += 1;
    if (limits.nodes > maxNodes || depth > maxDepth) throw new ManifestInputShapeError("manifest input exceeds snapshot limits");
    if (input === null || typeof input === "string" ||
        typeof input === "boolean" || typeof input === "number") return input;
    if (typeof input !== "object") throw new ManifestInputShapeError("manifest input contains unsupported values");
    if (Array.isArray(input)) {
      if (Object.getPrototypeOf(input) !== Array.prototype) {
        throw new ManifestInputShapeError("manifest input array is invalid");
      }
      const lengthDescriptor = Object.getOwnPropertyDescriptor(input, "length");
      const length = lengthDescriptor?.value;
      if (!lengthDescriptor || !("value" in lengthDescriptor) ||
          !Number.isSafeInteger(length) || length < 0 || length > 4096) {
        throw new ManifestInputShapeError("manifest input array length is invalid");
      }
      const keys = Reflect.ownKeys(input);
      if (keys.length !== length + 1 || !keys.includes("length")) {
        throw new ManifestInputShapeError("manifest input array is sparse or decorated");
      }
      const copy = [];
      for (let index = 0; index < length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
        if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
          throw new ManifestInputShapeError("manifest input array contains an accessor or hole");
        }
        copy.push(visit(descriptor.value, depth + 1));
      }
      return copy;
    }
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new ManifestInputShapeError("manifest input record is not plain");
    }
    const keys = Reflect.ownKeys(input);
    if (keys.length > 64 || keys.some(key => typeof key !== "string")) {
      throw new ManifestInputShapeError("manifest input record has unsupported keys");
    }
    const copy = Object.create(null);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
        throw new ManifestInputShapeError("manifest input record contains an accessor or hidden field");
      }
      copy[key] = visit(descriptor.value, depth + 1);
    }
    return copy;
  }
  return visit(value, 0);
}

/**
 * Public verifier snapshots manifest and trust inputs from own data
 * descriptors before any validation, canonicalization, or cryptographic work.
 * Hostile Proxy reflection failures are converted to a stable rejection.
 */
export function authenticateHistoricalTokenAccountCaptureManifest(manifest, trust) {
  try {
    const safeManifest = snapshotManifestInput(manifest);
    const safeTrust = snapshotManifestInput(trust);
    return authenticateHistoricalTokenAccountCaptureManifestUnchecked(safeManifest, safeTrust);
  } catch (error) {
    return reject(error instanceof ManifestInputShapeError
      ? "invalid-manifest-shape"
      : "manifest-input-inspection-failed");
  }
}
