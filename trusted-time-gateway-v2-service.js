import { collectAndVerifyRoughtimeV1TcpTwoRoundSequence } from "./roughtime-rfc10049-tcp-transport.js";
import { createTrustedTimeV2GatewayServiceWithCollector } from "./trusted-time-gateway-v2-service-core.js";

/**
 * Production gateway entry point.
 *
 * The cryptographic collector is deliberately fixed here. Callers cannot
 * replace it through configuration or request data. Tests that need synthetic
 * collector output must import the explicitly test-oriented core module.
 */
export function createTrustedTimeV2GatewayService({
  operators,
  connect,
  gatewayKeyId,
  gatewayPrivateKey,
  timeoutMs = 5000,
  maxUncertaintyMs = 10_000,
  retry = {}
} = {}) {
  return createTrustedTimeV2GatewayServiceWithCollector({
    operators,
    connect,
    gatewayKeyId,
    gatewayPrivateKey,
    timeoutMs,
    maxUncertaintyMs,
    retry,
    collectSequence: collectAndVerifyRoughtimeV1TcpTwoRoundSequence
  });
}
