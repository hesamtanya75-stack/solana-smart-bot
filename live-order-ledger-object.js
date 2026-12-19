/**
 * Isolated SQLite Durable Object for verified evidence idempotency.
 * Internal Worker binding only; this object cannot sign or submit swaps.
 */
import { LiveOrderLedger } from "./live-order-ledger.js";
import { validateOrderRecord } from "./live-order-lifecycle.js";
import { reservePreparedEvidence } from "./live-order-evidence-reservation.js";
import { reconcileFinalizedSignatureWithDistinctEndpoints } from "./solana-signature-reconciler.js";
import { resolveSolanaRpcEndpoints } from "./solana-rpc-config.js";

async function readBoundedJsonRequest(request, maxBytes) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return { ok: false, status: 415, error: "JSON content type required" };
  }
  const declared = request.headers.get("Content-Length");
  let declaredLength = null;
  if (declared !== null) {
    if (!/^\d+$/.test(declared)) return { ok: false, status: 400, error: "Content-Length is invalid" };
    declaredLength = Number(declared);
    if (!Number.isSafeInteger(declaredLength)) return { ok: false, status: 400, error: "Content-Length is invalid" };
    if (declaredLength > maxBytes) return { ok: false, status: 413, error: "Reservation request is too large" };
  }
  const reader = request.body?.getReader?.();
  if (!reader) return { ok: false, status: 400, error: "Request body is missing" };
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!(value instanceof Uint8Array)) {
      await reader.cancel().catch(() => {});
      return { ok: false, status: 400, error: "Request body is malformed" };
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return { ok: false, status: 413, error: "Reservation request is too large" };
    }
    chunks.push(value);
  }
  if (declaredLength !== null && total !== declaredLength) {
    return { ok: false, status: 400, error: "Content-Length does not match request body" };
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let source;
  try { source = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return { ok: false, status: 400, error: "Request body is not valid UTF-8" }; }
  try {
    const value = JSON.parse(source);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, status: 400, error: "Invalid ledger payload" };
    }
    return { ok: true, value };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON payload" };
  }
}

function canonicalizeJson(value) {
  if (Array.isArray(value)) return value.map(canonicalizeJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalizeJson(value[key])]));
  }
  return value;
}

async function fingerprintOrderRecord(record) {
  const validation = validateOrderRecord(record);
  if (!validation.ok || record.status !== "created") {
    throw new TypeError("Only a valid created order can be fingerprinted");
  }
  const canonical = JSON.stringify(canonicalizeJson(record));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function reply(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

export class LiveOrderLedgerObject {
  constructor(ctx, env, {
    fetchImpl = fetch,
    now = Date.now,
    // Production default is deliberately closed: distinct DNS names do not
    // prove independent RPC ownership, hosting, upstreams, or control planes.
    // Tests may inject a policy to exercise reconciliation mechanics only.
    rpcProviderPairPolicy = () => false
  } = {}) {
    this.ctx = ctx;
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.now = now;
    const configuredProviders = resolveSolanaRpcEndpoints(env).endpoints
      .filter(endpoint => !endpoint.fallback);
    const primaryRpc = configuredProviders[0];
    const corroboratingRpc = configuredProviders.find(endpoint =>
      endpoint !== primaryRpc &&
      new URL(endpoint.url).hostname.toLowerCase() !== new URL(primaryRpc?.url || "https://invalid.example").hostname.toLowerCase()
    );
    // Two distinct endpoint hostnames are only transport-level corroboration.
    // Do not enable terminal settlement until an independently reviewed provider
    // pair policy is supplied. The production default above approves no pair.
    const providerPairApproved = Boolean(
      primaryRpc && corroboratingRpc &&
      rpcProviderPairPolicy(primaryRpc, corroboratingRpc) === true
    );
    this.ledger = new LiveOrderLedger(ctx.storage, providerPairApproved ? {
      reconcileSignature: signature => reconcileFinalizedSignatureWithDistinctEndpoints({
        signature,
        rpcUrl: primaryRpc.url,
        corroboratingRpcUrl: corroboratingRpc.url,
        fetchImpl: this.fetchImpl,
        now: this.now
      })
    } : {});
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "POST") return reply({ error: "Not found" }, 404);
    if (url.pathname !== "/reserve-evidence" &&
        url.pathname !== "/create-order" &&
        url.pathname !== "/transition-order" &&
        url.pathname !== "/reconcile-order") {
      return reply({ error: "Not found" }, 404);
    }
    const secret = this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET;
    if (typeof secret !== "string" || secret.length < 32) {
      return reply({ error: "Ledger evidence verification is not configured" }, 503);
    }
    try {
      const parsed = await readBoundedJsonRequest(request, 8192);
      if (!parsed.ok) return reply({ error: parsed.error }, parsed.status);
      const body = parsed.value;

      if (url.pathname === "/reserve-evidence") {
        if (Object.keys(body).sort().join(",") !== "attestation,binding") {
          return reply({ error: "Invalid reservation payload" }, 400);
        }
        const result = await reservePreparedEvidence({
          binding: body.binding,
          attestation: body.attestation,
          ledger: this.ledger,
          secret
        });
        if (!result.ok) return reply(result, result.conflict ? 409 : 400);
        return reply({ ok: true, reservation: result });
      }

      if (url.pathname === "/create-order") {
        if (Object.keys(body).sort().join(",") !== "record") {
          return reply({ error: "Invalid create-order payload" }, 400);
        }
        const requestHash = await fingerprintOrderRecord(body.record);
        const result = await this.ledger.create(body.record, requestHash);
        return reply(result, result.ok ? 200 : result.conflict ? 409 : 400);
      }

      if (url.pathname === "/transition-order") {
        if (Object.keys(body).sort().join(",") !== "expectedVersion,metadata,nextStatus,orderId") {
          return reply({ error: "Invalid transition-order payload" }, 400);
        }
        const result = await this.ledger.transition(
          body.orderId, body.expectedVersion, body.nextStatus, body.metadata
        );
        return reply(result, result.conflict ? 409 : result.ok ? 200 : 400);
      }

      if (url.pathname === "/reconcile-order") {
        if (Object.keys(body).sort().join(",") !== "expectedVersion,orderId") {
          return reply({ error: "Invalid reconcile-order payload" }, 400);
        }
        const result = await this.ledger.reconcile(body.orderId, body.expectedVersion);
        const unavailable = result.reason === "Server-side signature reconciler is not configured" ||
          result.reason === "Server-side signature reconciliation failed";
        return reply(result, result.conflict ? 409 : result.ok ? 200 : unavailable ? 503 : 400);
      }
      return reply({ error: "Not found" }, 404);
    } catch {
      return reply({ error: "Reservation failed closed" }, 400);
    }
  }
}
