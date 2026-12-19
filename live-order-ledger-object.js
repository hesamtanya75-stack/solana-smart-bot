/**
 * Isolated SQLite Durable Object for verified evidence idempotency.
 * Internal Worker binding only; this object cannot sign or submit swaps.
 */
import { LiveOrderLedger } from "./live-order-ledger.js";
import { reservePreparedEvidence } from "./live-order-evidence-reservation.js";
import { reconcileFinalizedSignatureWithIndependentProviders } from "./solana-signature-reconciler.js";
import { resolveSolanaRpcEndpoints } from "./solana-rpc-config.js";

function reply(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

export class LiveOrderLedgerObject {
  constructor(ctx, env, { fetchImpl = fetch, now = Date.now } = {}) {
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
    // A single configured RPC is insufficient evidence for terminal settlement.
    this.ledger = new LiveOrderLedger(ctx.storage, primaryRpc && corroboratingRpc ? {
      reconcileSignature: signature => reconcileFinalizedSignatureWithIndependentProviders({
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
    const length = request.headers.get("Content-Length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > 8192)) {
      return reply({ error: "Reservation request is too large" }, 413);
    }
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).length > 8192) return reply({ error: "Reservation request is too large" }, 413);
      if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return reply({ error: "JSON content type required" }, 415);
      }
      const body = JSON.parse(raw);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return reply({ error: "Invalid ledger payload" }, 400);
      }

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
        if (Object.keys(body).sort().join(",") !== "record,requestHash") {
          return reply({ error: "Invalid create-order payload" }, 400);
        }
        const result = await this.ledger.create(body.record, body.requestHash);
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
