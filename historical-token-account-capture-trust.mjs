const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const CONFIG_SCHEMA = "solana-historical-capture-trust-anchors/v1";

function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    encoded = BASE58[Number(number % 58n)] + encoded;
    number /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    encoded = "1" + encoded;
  }
  return encoded;
}

function decodeCanonicalBase58(value, expectedLength) {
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
  const decoded = Uint8Array.from(bytes);
  return encodeBase58(decoded) === value ? decoded : null;
}

function unconfigured(reason) {
  return Object.freeze({
    schema: CONFIG_SCHEMA,
    status: "unconfigured",
    configured: false,
    verified: false,
    reason
  });
}

/**
 * Loads trust anchors exclusively from server-side Worker environment bindings.
 * Never pass request bodies, headers, dashboard state, or capture-store fields
 * as the env argument. This function intentionally does not read or create
 * private key material and does not initialize a stream cursor.
 */
export function loadHistoricalCaptureTrustAnchorsFromWorkerEnv(env) {
  if (!env || typeof env !== "object" || Array.isArray(env)) {
    return unconfigured("worker-environment-unavailable");
  }

  // Treat environment bindings as a trust boundary: read only own data
  // descriptors, never invoke getters or accept inherited/spoofed values.
  let descriptors;
  try {
    descriptors = Object.getOwnPropertyDescriptors(env);
  } catch {
    return unconfigured("worker-environment-inspection-failed");
  }
  const binding = key => {
    const descriptor = descriptors[key];
    return descriptor && Object.hasOwn(descriptor, "value") && descriptor.enumerable === true
      ? descriptor.value
      : undefined;
  };
  const configVersion = binding("HISTORICAL_CAPTURE_TRUST_CONFIG_VERSION");
  const operatorKeyId = binding("HISTORICAL_CAPTURE_OPERATOR_KEY_ID");
  const operatorPublicKey = binding("HISTORICAL_CAPTURE_OPERATOR_PUBLIC_KEY");
  const streamId = binding("HISTORICAL_CAPTURE_STREAM_ID");
  const rootAnchorId = binding("HISTORICAL_CAPTURE_ROOT_ANCHOR_ID");
  const rootSlotText = binding("HISTORICAL_CAPTURE_ROOT_ANCHOR_SLOT");
  const rootBlockhash = binding("HISTORICAL_CAPTURE_ROOT_ANCHOR_BLOCKHASH");
  const clusterGenesisHash = binding("HISTORICAL_CAPTURE_CLUSTER_GENESIS_HASH");
  const providerId = binding("HISTORICAL_CAPTURE_PROVIDER_ID");
  const streamEpoch = binding("HISTORICAL_CAPTURE_STREAM_EPOCH");
  const allowedEventKindsText = binding("HISTORICAL_CAPTURE_ALLOWED_EVENT_KINDS");

  if ([configVersion, operatorKeyId, operatorPublicKey, streamId,
       rootAnchorId, rootSlotText, rootBlockhash, clusterGenesisHash,
       providerId, streamEpoch, allowedEventKindsText].some(value =>
         typeof value !== "string" || value.length === 0)) {
    return unconfigured("trusted-anchor-bindings-missing");
  }

  if (configVersion !== "1" ||
      !/^[A-Za-z0-9._-]{1,64}$/.test(operatorKeyId) ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(streamId) ||
      !/^[A-Za-z0-9._-]{1,64}$/.test(rootAnchorId) ||
      !/^(0|[1-9][0-9]{0,15})$/.test(rootSlotText)) {
    return unconfigured("trusted-anchor-configuration-invalid");
  }

  const operatorKeyBytes = decodeCanonicalBase58(operatorPublicKey, 32);
  const rootHashBytes = decodeCanonicalBase58(rootBlockhash, 32);
  const genesisHashBytes = decodeCanonicalBase58(clusterGenesisHash, 32);
  const rootSlot = Number(rootSlotText);
  const allowedEventKinds = allowedEventKindsText.split(",");
  if (!operatorKeyBytes || !rootHashBytes || !genesisHashBytes ||
      !Number.isSafeInteger(rootSlot) ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(providerId) ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(streamEpoch) ||
      allowedEventKinds.length < 1 || allowedEventKinds.length > 64 ||
      allowedEventKinds.some(kind => !/^[a-z][a-z0-9._-]{0,63}$/.test(kind)) ||
      new Set(allowedEventKinds).size !== allowedEventKinds.length) {
    return unconfigured("trusted-anchor-encoding-invalid");
  }

  const rootAnchor = Object.freeze({
    id: rootAnchorId,
    slot: rootSlot,
    blockhash: rootBlockhash
  });
  return Object.freeze({
    schema: CONFIG_SCHEMA,
    status: "configured",
    configured: true,
    verified: false,
    operatorKeyId,
    pinnedOperatorPublicKey: operatorPublicKey,
    expectedStreamId: streamId,
    rootAnchor,
    eventTrust: Object.freeze({
      eventSchema: "solana-historical-capture-event/v1",
      clusterGenesisHash,
      providerId,
      streamId,
      streamEpoch,
      allowedEventKinds: Object.freeze(allowedEventKinds)
    })
  });
}
