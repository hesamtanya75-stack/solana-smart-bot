import { collectAndVerifyRoughtimeV1TcpTwoRoundSequence } from "./roughtime-rfc10049-tcp-transport.js";
import { evaluateTrustedTimeQuorum } from "./trusted-time-quorum-policy.js";
import { trustedTimeV2SigningPayload } from "./trusted-time-attestation-v2.js";

const NONCE_PATTERN = /^[a-f0-9]{64}$/;
const OPERATOR_PATTERN = /^[a-z0-9][a-z0-9.-]{2,127}$/;

function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function toBase64(value) {
  const bytes = asBytes(value);
  if (!bytes) throw new TypeError("signature bytes are invalid");
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function validGatewayConfig({ operators, connect, gatewayKeyId, gatewayPrivateKey }) {
  if (!Array.isArray(operators) || operators.length !== 3 ||
      typeof connect !== "function" ||
      typeof gatewayKeyId !== "string" ||
      !/^[A-Za-z0-9._-]{1,64}$/.test(gatewayKeyId) ||
      !gatewayPrivateKey) return false;
  const normalized = operators.map(operator => ({
    operatorId: operator?.operatorId,
    hostname: operator?.hostname,
    port: operator?.port ?? 5319,
    rootPublicKey: asBytes(operator?.rootPublicKey),
    legalEntityId: operator?.independence?.legalEntityId,
    operationalControlId: operator?.independence?.operationalControlId,
    hostingControlId: operator?.independence?.hostingControlId,
    upstreamTimeSourceIds: operator?.independence?.upstreamTimeSourceIds
  }));
  if (!normalized.every(operator =>
        typeof operator.operatorId === "string" && OPERATOR_PATTERN.test(operator.operatorId) &&
        typeof operator.hostname === "string" && operator.hostname.length > 0 &&
        Number.isInteger(operator.port) && operator.port >= 1 && operator.port <= 65535 &&
        operator.rootPublicKey?.byteLength === 32 &&
        typeof operator.legalEntityId === "string" && /^[a-z0-9][a-z0-9._-]{2,127}$/.test(operator.legalEntityId) &&
        typeof operator.operationalControlId === "string" && /^[a-z0-9][a-z0-9._-]{2,127}$/.test(operator.operationalControlId) &&
        typeof operator.hostingControlId === "string" && /^[a-z0-9][a-z0-9._-]{2,127}$/.test(operator.hostingControlId) &&
        Array.isArray(operator.upstreamTimeSourceIds) && operator.upstreamTimeSourceIds.length > 0 &&
        operator.upstreamTimeSourceIds.every(id => typeof id === "string" && /^[a-z0-9][a-z0-9._-]{2,127}$/.test(id)) &&
        new Set(operator.upstreamTimeSourceIds).size === operator.upstreamTimeSourceIds.length) ||
      new Set(normalized.map(operator => operator.operatorId)).size !== 3 ||
      new Set(normalized.map(operator => operator.hostname.toLowerCase() + ":" + operator.port)).size !== 3 ||
      new Set(normalized.map(operator => Array.from(operator.rootPublicKey).join(","))).size !== 3 ||
      new Set(normalized.map(operator => operator.legalEntityId)).size !== 3 ||
      new Set(normalized.map(operator => operator.operationalControlId)).size !== 3 ||
      new Set(normalized.map(operator => operator.hostingControlId)).size !== 3 ||
      new Set(normalized.flatMap(operator => operator.upstreamTimeSourceIds)).size !==
        normalized.reduce((count, operator) => count + operator.upstreamTimeSourceIds.length, 0)) {
    return false;
  }
  return true;
}

/**
 * Internal orchestration core. The collector seam exists for deterministic tests;
 * production callers must use trusted-time-gateway-v2-service.js, which binds the
 * reviewed collector and does not accept a caller-supplied collector.
 *
 * Gateway-side orchestration only. It requires three externally governed
 * operator/root configurations and an injected TCP connector. Each operator
 * configuration must include externally reviewed legal-entity, operational-
 * control, hosting-control, and upstream-time-source identifiers. These
 * identifiers are assertions from a reviewed provisioning record, not proof
 * of real-world independence; evidence review remains a separate gate.
 * The collector
 * verifies six real RFC 10049 packets (three operators, two chained rounds);
 * this module intersects both rounds per operator, applies the three-source
 * quorum, and signs the nonce-bound V2 envelope.
 *
 * This module does not provide HTTP hosting, DNS/operator discovery, root-key
 * provisioning, or proof of real-world operator/upstream independence.
 */
export function createTrustedTimeV2GatewayServiceWithCollector({
  operators,
  connect,
  gatewayKeyId,
  gatewayPrivateKey,
  collectSequence = collectAndVerifyRoughtimeV1TcpTwoRoundSequence,
  timeoutMs = 5000,
  maxUncertaintyMs = 10_000,
  retry = {}
} = {}) {
  const config = { operators, connect, gatewayKeyId, gatewayPrivateKey };
  if (!validGatewayConfig(config) || typeof collectSequence !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 15000 ||
      !Number.isSafeInteger(maxUncertaintyMs) || maxUncertaintyMs < 1 ||
      maxUncertaintyMs > 10_000 ||
      (retry !== null && (typeof retry !== "object" || Array.isArray(retry)))) {
    throw new TypeError("Trusted Time V2 gateway service configuration is invalid");
  }

  // Snapshot operator identities, endpoints, and roots at construction so a
  // caller cannot mutate the trust configuration after the service is created.
  const pinnedOperators = Object.freeze(operators.map(operator => Object.freeze({
    operatorId: operator.operatorId,
    hostname: operator.hostname,
    port: operator.port ?? 5319,
    rootPublicKey: new Uint8Array(asBytes(operator.rootPublicKey)),
    independence: Object.freeze({
      legalEntityId: operator.independence.legalEntityId,
      operationalControlId: operator.independence.operationalControlId,
      hostingControlId: operator.independence.hostingControlId,
      upstreamTimeSourceIds: Object.freeze([...operator.independence.upstreamTimeSourceIds])
    })
  })));
  const configuredIds = pinnedOperators.map(operator => operator.operatorId).sort();
  const retryPolicy = Object.freeze({
    maxAttempts: retry?.maxAttempts,
    baseDelayMs: retry?.baseDelayMs,
    maxDelayMs: retry?.maxDelayMs,
    sleep: retry?.sleep,
    random: retry?.random
  });

  return Object.freeze({
    async issue({ nonce } = {}) {
      if (typeof nonce !== "string" || !NONCE_PATTERN.test(nonce)) {
        return { ok: false, reason: "Trusted Time V2 request nonce is invalid" };
      }

      const firstNonce = Uint8Array.from(
        nonce.match(/.{2}/g),
        byte => Number.parseInt(byte, 16)
      );
      let collected;
      try {
        collected = await collectSequence({
          operators: pinnedOperators.map(operator => ({
            ...operator,
            rootPublicKey: new Uint8Array(operator.rootPublicKey)
          })),
          connect,
          timeoutMs,
          maxUncertaintyMs,
          firstNonce,
          retry: retryPolicy
        });
      } catch {
        return { ok: false, reason: "Roughtime quorum collection failed" };
      }
      if (!collected?.ok) {
        return { ok: false, reason: "Roughtime quorum collection failed" };
      }
      if (!Array.isArray(collected.samples) ||
          collected.samples.length !== 6 ||
          !Array.isArray(collected.operatorIds) ||
          collected.operatorIds.length !== 3 ||
          [...collected.operatorIds].sort().join("|") !== configuredIds.join("|")) {
        return { ok: false, reason: "three-operator two-round Roughtime verification failed" };
      }

      const byOperator = new Map(configuredIds.map(id => [id, []]));
      for (const sample of collected.samples) {
        if (!sample || !byOperator.has(sample.operatorId) ||
            !Number.isSafeInteger(sample.lowerBoundMs) ||
            !Number.isSafeInteger(sample.upperBoundMs) ||
            sample.lowerBoundMs <= 0 ||
            sample.upperBoundMs < sample.lowerBoundMs) {
          return { ok: false, reason: "verified Roughtime sample interval is malformed" };
        }
        byOperator.get(sample.operatorId).push(sample);
      }

      const perOperator = [];
      for (const operatorId of configuredIds) {
        const rounds = byOperator.get(operatorId);
        if (rounds.length !== 2) {
          return { ok: false, reason: "each trusted-time operator must have two verified rounds" };
        }
        const lowerBoundMs = Math.max(...rounds.map(sample => sample.lowerBoundMs));
        const upperBoundMs = Math.min(...rounds.map(sample => sample.upperBoundMs));
        if (lowerBoundMs > upperBoundMs) {
          return { ok: false, reason: "operator round intervals do not overlap" };
        }
        perOperator.push({
          verified: true,
          operatorId,
          timestampMs: lowerBoundMs + Math.floor((upperBoundMs - lowerBoundMs) / 2),
          uncertaintyMs: Math.ceil((upperBoundMs - lowerBoundMs) / 2)
        });
      }

      const quorum = evaluateTrustedTimeQuorum(perOperator);
      if (!quorum.ok) return quorum;

      const fields = {
        keyId: gatewayKeyId,
        nonce,
        timestampMs: quorum.timestampMs,
        uncertaintyMs: quorum.uncertaintyMs,
        sourceOperatorIds: [...quorum.operatorIds].sort()
      };
      try {
        const payload = new TextEncoder().encode(trustedTimeV2SigningPayload(fields));
        const signature = await crypto.subtle.sign(
          { name: "Ed25519" }, gatewayPrivateKey, payload
        );
        return {
          ok: true,
          attestation: { ...fields, signature: toBase64(signature) },
          evidence: {
            protocol: "RFC 10049 v1",
            transport: "tcp",
            verifiedRoundCount: 6,
            sourceCount: 3,
            sourceOperatorIds: fields.sourceOperatorIds
          }
        };
      } catch {
        return { ok: false, reason: "Trusted Time V2 gateway could not sign attestation" };
      }
    }
  });
}
