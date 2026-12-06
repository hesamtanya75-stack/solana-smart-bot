/**
 * Isolated SQLite Durable Object for verified evidence idempotency.
 * Internal Worker binding only; this object cannot sign or submit swaps.
 */
import { LiveOrderLedger } from "./live-order-ledger.js";
import { reservePreparedEvidence } from "./live-order-evidence-reservation.js";
import { reconcileFinalizedSwapSettlement } from "./solana-swap-settlement.js";
import { resolveSolanaRpcEndpoints } from "./solana-rpc-config.js";
import { readBoundedRequestText } from "./bounded-request-body.js";

function reply(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

export class LiveOrderLedgerObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    const configuredRpc = resolveSolanaRpcEndpoints(env).endpoints.find(endpoint => !endpoint.fallback);
    this.ledger = new LiveOrderLedger(ctx.storage, {
      integritySecret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET,
      ...(configuredRpc ? {
      reconcileSignature: signature => reconcileFinalizedSwapSettlement({
        signature,
        rpcUrl: configuredRpc.url
      })
    } : {})
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "POST") return reply({ error: "Not found" }, 404);

    if (url.pathname === "/reconcile") {
      const length = request.headers.get("Content-Length");
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > 1024)) {
        return reply({ error: "Reconciliation request is too large" }, 413);
      }
      if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return reply({ error: "JSON content type required" }, 415);
      }
      try {
        const { text: raw, byteLength: actualLength } = await readBoundedRequestText(request, 1024);
        if (length !== null && Number(length) !== actualLength) {
          return reply({ error: "Content-Length does not match request body" }, 400);
        }
        const body = JSON.parse(raw);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).sort().join(",") !== "expectedVersion,orderId" ||
            typeof body.orderId !== "string" || !Number.isSafeInteger(body.expectedVersion) ||
            body.expectedVersion < 1) {
          return reply({ error: "Invalid reconciliation payload" }, 400);
        }
        const result = await this.ledger.reconcile(body.orderId, body.expectedVersion);
        if (!result.ok) {
          const status = result.rateLimited ? 429 : result.conflict ? 409 :
            result.reason === "Server-side signature reconciler is not configured" ? 503 : 400;
          return reply(result, status);
        }
        return reply({ ok: true, reconciliation: result });
      } catch (error) {
        if (error?.code === "BODY_TOO_LARGE") {
          return reply({ error: "Reconciliation request is too large" }, 413);
        }
        return reply({ error: "Reconciliation failed closed" }, 503);
      }
    }

    if (url.pathname !== "/reserve-evidence") return reply({ error: "Not found" }, 404);
    const secret = this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET;
    if (typeof secret !== "string" || secret.length < 32) {
      return reply({ error: "Ledger evidence verification is not configured" }, 503);
    }
    const length = request.headers.get("Content-Length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > 8192)) {
      return reply({ error: "Reservation request is too large or malformed" }, 413);
    }
    if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return reply({ error: "JSON content type required" }, 415);
    }
    try {
      const { text: raw, byteLength: actualLength } = await readBoundedRequestText(request, 8192);
      if (length !== null && Number(length) !== actualLength) {
        return reply({ error: "Content-Length does not match request body" }, 400);
      }
      const body = JSON.parse(raw);
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).sort().join(",") !== "attestation,binding") {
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
    } catch (error) {
      if (error?.code === "BODY_TOO_LARGE") {
        return reply({ error: "Reservation request is too large" }, 413);
      }
      return reply({ error: "Reservation failed closed" }, 400);
    }
  }
}
